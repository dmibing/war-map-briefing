#!/usr/bin/env node
// 地理预处理：取高程 → 晕渲 + 等高线；整理河流、道路、地名 → <episode>/geo/geo.json
// 用法: node prep_geo.mjs <episode_dir> [--woods-masks]
// 只用 Node 内置模块；高程瓦片来自 AWS Terrain Tiles（terrarium，开放数据），首次下载后缓存到 geo/cache
import fs from 'node:fs';
import path from 'node:path';
import { decodePNG, encodePNGGray } from './lib/png.mjs';

const TILE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const mercX = (lon, z) => (lon + 180) / 360 * 256 * 2 ** z;
const mercY = (lat, z) => { const la = lat * Math.PI / 180; return (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * 256 * 2 ** z; };
const lonOf = (px, z) => px / (256 * 2 ** z) * 360 - 180;
const latOf = (py, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * py / (256 * 2 ** z)))) * 180 / Math.PI;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tile(z, x, y, cache) {
  const p = path.join(cache, String(z), String(x), `${y}.png`);
  if (fs.existsSync(p)) return fs.readFileSync(p);
  const url = TILE.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const b = Buffer.from(await r.arrayBuffer());
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, b);
      return b;
    } catch (e) { last = e; await sleep(1500 * (i + 1)); }
  }
  throw new Error(`高程瓦片下载失败 ${z}/${x}/${y}: ${last}`);
}

function fixNodata(elev, W, H) {
  for (let pass = 0; pass < 3; pass++) {
    const bad = [];
    for (let i = 0; i < elev.length; i++) if (elev[i] < 0 || elev[i] > 9000) bad.push(i);
    if (!bad.length) break;
    for (const i of bad) {
      const x = i % W, y = (i - x) / W;
      let s = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const v = elev[yy * W + xx];
        if (v >= 0 && v <= 9000) { s += v; n++; }
      }
      if (n) elev[i] = s / n;
    }
  }
}

async function mosaic(area, cache) {
  const z = area.z, [w, s, e, n] = area.bbox;
  const x0 = Math.floor(mercX(w, z) / 256), x1 = Math.floor(mercX(e, z) / 256);
  const y0 = Math.floor(mercY(n, z) / 256), y1 = Math.floor(mercY(s, z) / 256);
  const W = (x1 - x0 + 1) * 256, H = (y1 - y0 + 1) * 256;
  const elev = new Float32Array(W * H);
  const jobs = [];
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) jobs.push([tx, ty]);
  let idx = 0;
  async function worker() {
    while (idx < jobs.length) {
      const [tx, ty] = jobs[idx++];
      const im = decodePNG(await tile(z, tx, ty, cache));
      const ox = (tx - x0) * 256, oy = (ty - y0) * 256, ch = im.channels;
      for (let y = 0; y < 256; y++) {
        const src = y * im.width * ch, dst = (oy + y) * W + ox;
        for (let x = 0; x < 256; x++) {
          const i = src + x * ch;
          elev[dst + x] = im.data[i] * 256 + im.data[i + 1] + im.data[i + 2] / 256 - 32768;
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  fixNodata(elev, W, H);
  return { elev, W, H, px: { x0: x0 * 256, y0: y0 * 256, w: W, h: H } };
}

function hillshade(elev, W, H, z, latMid, zf = 1.6) {
  const mpp = 156543.03392 * Math.cos(latMid * Math.PI / 180) / 2 ** z;
  const out = new Uint8Array(W * H);
  const alt = Math.PI / 4, az = 315 * Math.PI / 180, sinAlt = Math.sin(alt);
  for (let y = 0; y < H; y++) {
    const ym = Math.max(0, y - 1), yp = Math.min(H - 1, y + 1);
    for (let x = 0; x < W; x++) {
      const xm = Math.max(0, x - 1), xp = Math.min(W - 1, x + 1);
      const gx = (elev[y * W + xp] - elev[y * W + xm]) / ((xp - xm) * mpp);
      const gy = (elev[yp * W + x] - elev[ym * W + x]) / ((yp - ym) * mpp);
      const slope = Math.PI / 2 - Math.atan(zf * Math.hypot(gx, gy));
      const aspect = Math.atan2(-gx, gy);
      let hs = sinAlt * Math.sin(slope) + Math.cos(alt) * Math.cos(slope) * Math.cos(az - aspect);
      hs = Math.min(1, Math.max(0, hs / sinAlt));
      out[y * W + x] = Math.round(255 * (0.30 + 0.70 * hs));
    }
  }
  return out;
}

function writeWoodSlope(outDir, area, { elev, W, H }, latMid) {
  const mpp = 156543.03392 * Math.cos(latMid * Math.PI / 180) / 2 ** area.z;
  const radius = Math.max(1, Math.round(100 / mpp));
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const north = Math.max(0, y - radius), south = Math.min(H - 1, y + radius);
    for (let x = 0; x < W; x++) {
      const west = Math.max(0, x - radius), east = Math.min(W - 1, x + radius);
      const dx = (elev[y * W + east] - elev[y * W + west]) / ((east - west) * mpp);
      const dy = (elev[south * W + x] - elev[north * W + x]) / ((south - north) * mpp);
      const slope = Math.hypot(dx, dy);
      out[y * W + x] = Math.round(255 * Math.max(0, Math.min(1, (slope - 0.07) / 0.32)));
    }
  }
  const name = `woods_${area.id}.png`;
  fs.writeFileSync(path.join(outDir, name), encodePNGGray(W, H, out));
  return name;
}

export function contourLines(elev, W, H, level, minLen) {
  const OFF = (W + 1) * (H + 1);
  const segA = [], segB = [];
  const pos = new Map();
  const eT = (x, y) => y * (W + 1) + x, eB = (x, y) => (y + 1) * (W + 1) + x;
  const eL = (x, y) => OFF + y * (W + 1) + x, eR = (x, y) => OFF + y * (W + 1) + x + 1;
  const setH = (id, x, y, v0, v1) => { if (!pos.has(id)) pos.set(id, [x + (level - v0) / (v1 - v0), y]); };
  const setV = (id, x, y, v0, v1) => { if (!pos.has(id)) pos.set(id, [x, y + (level - v0) / (v1 - v0)]); };
  const push = (a, b) => { segA.push(a); segB.push(b); };
  for (let y = 0; y < H - 1; y++) {
    const r0 = y * W, r1 = (y + 1) * W;
    for (let x = 0; x < W - 1; x++) {
      const a = elev[r0 + x], b = elev[r0 + x + 1], c = elev[r1 + x + 1], d = elev[r1 + x];
      const code = (a >= level ? 8 : 0) | (b >= level ? 4 : 0) | (c >= level ? 2 : 0) | (d >= level ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const T = eT(x, y), B = eB(x, y), L = eL(x, y), R = eR(x, y);
      switch (code) {
        case 1: case 14: setV(L, x, y, a, d); setH(B, x, y + 1, d, c); push(L, B); break;
        case 2: case 13: setH(B, x, y + 1, d, c); setV(R, x + 1, y, b, c); push(B, R); break;
        case 3: case 12: setV(L, x, y, a, d); setV(R, x + 1, y, b, c); push(L, R); break;
        case 4: case 11: setH(T, x, y, a, b); setV(R, x + 1, y, b, c); push(T, R); break;
        case 6: case 9: setH(T, x, y, a, b); setH(B, x, y + 1, d, c); push(T, B); break;
        case 7: case 8: setV(L, x, y, a, d); setH(T, x, y, a, b); push(L, T); break;
        case 5: setV(L, x, y, a, d); setH(T, x, y, a, b); setH(B, x, y + 1, d, c); setV(R, x + 1, y, b, c); push(L, T); push(B, R); break;
        case 10: setH(T, x, y, a, b); setV(R, x + 1, y, b, c); setV(L, x, y, a, d); setH(B, x, y + 1, d, c); push(T, R); push(L, B); break;
      }
    }
  }
  const adj = new Map();
  for (let i = 0; i < segA.length; i++) {
    for (const e of [segA[i], segB[i]]) { let l = adj.get(e); if (!l) { l = []; adj.set(e, l); } l.push(i); }
  }
  const used = new Uint8Array(segA.length);
  const lines = [];
  for (let i = 0; i < segA.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const ids = [segA[i], segB[i]];
    let cur = segB[i];
    for (;;) {
      const l = adj.get(cur); let nxt = -1;
      for (const j of l) if (!used[j]) { nxt = j; break; }
      if (nxt < 0) break;
      used[nxt] = 1;
      cur = segA[nxt] === cur ? segB[nxt] : segA[nxt];
      ids.push(cur);
    }
    cur = segA[i];
    for (;;) {
      const l = adj.get(cur); let nxt = -1;
      for (const j of l) if (!used[j]) { nxt = j; break; }
      if (nxt < 0) break;
      used[nxt] = 1;
      cur = segA[nxt] === cur ? segB[nxt] : segA[nxt];
      ids.unshift(cur);
    }
    if (ids.length >= minLen) lines.push(ids.map((e) => pos.get(e)));
  }
  return lines;
}

export function dp(P, tol) {
  const n = P.length;
  if (n < 3) return P;
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b <= a + 1) continue;
    const ax = P[a][0], ay = P[a][1], dx = P[b][0] - ax, dy = P[b][1] - ay, L2 = dx * dx + dy * dy;
    let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const px = P[i][0] - ax, py = P[i][1] - ay;
      let d;
      if (L2 === 0) d = Math.hypot(px, py);
      else { let u = (px * dx + py * dy) / L2; u = u < 0 ? 0 : (u > 1 ? 1 : u); d = Math.hypot(px - u * dx, py - u * dy); }
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(P[i]);
  return out;
}

function loadLines(src) {
  const buf = fs.readFileSync(src.path);
  const enc = src.encoding && src.encoding !== 'utf8' ? src.encoding : 'utf8';
  let d = JSON.parse(enc === 'utf8' ? buf.toString('utf8') : new TextDecoder(enc).decode(buf));
  if (src.key) for (const k of src.key.split('.')) d = d[k];
  if (d.length && typeof d[0][0] === 'number') return [d];
  return d;
}

function clipLines(lines, bbox, margin = 0.4, tol = 0.0004) {
  const [w0, s0, e0, n0] = bbox;
  const w = w0 - margin, s = s0 - margin, e = e0 + margin, n = n0 + margin;
  const out = [];
  for (const seg of lines) {
    let cur = [];
    const flush = () => {
      if (cur.length >= 3) {
        const simp = dp(cur, tol);
        if (simp.length >= 3) out.push(simp.flatMap((p) => [+p[0].toFixed(5), +p[1].toFixed(5)]));
      }
      cur = [];
    };
    for (const p of seg) {
      if (p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n) cur.push(p);
      else flush();
    }
    flush();
  }
  return out;
}

// OpenStreetMap 数据（Overpass API）：河流与道路。镜像按可用性排序，失败自动换下一个
const MIRRORS = ['https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass-api.de/api/interpreter'];
async function overpass(query) {
  for (const url of MIRRORS) {
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'war-map-briefing/1.0 (local map render)' }, signal: AbortSignal.timeout(150000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const els = (await r.json()).elements || [];
      if (els.length) return { els, url };
    } catch (ex) { console.log(`OSM 数据源不可用 ${url}: ${ex.message}`); }
  }
  return null;
}

// cfg: { bbox:[w,s,e,n], names?: string[], cls?: { 名称: 'major' | 'main' } }
async function fetchRivers(cfg) {
  const [w, s, e, n] = cfg.bbox;
  const re = cfg.names && cfg.names.length ? `["name"~"^(${cfg.names.map((x) => x.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&')).join('|')})$"]` : '';
  const hit = await overpass(`[out:json][timeout:120];way["waterway"="river"]${re}(${s},${w},${n},${e});out geom;`);
  if (!hit) { console.log('OSM 河流数据未获取：本片不含 OSM 河流'); return []; }
  const byName = new Map();
  for (const el of hit.els) {
    const g = el.geometry || [];
    if (g.length < 2) continue;
    let len = 0;
    for (let i = 1; i < g.length; i++) len += Math.hypot(g[i].lon - g[i - 1].lon, g[i].lat - g[i - 1].lat);
    if (len < 0.02) continue; // 丢掉不足 2 公里的碎段，免得画面上出现孤零零的小蓝点
    const K = cfg.keep; // 同名河流不在战场范围内时，用 keep 只留战场附近的河段
    if (K && !g.some((p) => p.lon >= K[0] - 0.1 && p.lon <= K[2] + 0.1 && p.lat >= K[1] - 0.1 && p.lat <= K[3] + 0.1)) continue;
    const name = (el.tags && el.tags.name) || '(未命名)';
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(g.map((p) => [p.lon, p.lat]));
  }
  const out = [];
  for (const [name, lines] of byName) out.push({ name, cls: (cfg.cls && cfg.cls[name]) || 'main', lines });
  console.log(`OSM 河流 ${out.length} 条（${hit.url}）：${out.map((r) => r.name).join('、')}`);
  return out;
}

async function fetchRoads(bbox) {
  const [w, s, e, n] = bbox;
  const hit = await overpass(`[out:json][timeout:120];(way["highway"~"^(trunk|primary|secondary)$"](${s},${w},${n},${e});way["railway"="rail"](${s},${w},${n},${e}););out geom;`);
  if (!hit) { console.log('道路数据未获取，本片不含道路'); return []; }
  const roads = [];
  for (const el of hit.els) {
    const g = el.geometry || [];
    if (g.length < 2) continue;
    const cls = el.tags && el.tags.railway ? 'rail' : el.tags.highway;
    roads.push({ cls, line: g.flatMap((p) => [+p.lon.toFixed(5), +p.lat.toFixed(5)]) });
  }
  console.log(`道路 ${roads.length} 条（${hit.url}）`);
  return roads;
}

async function main() {
  const epDir = process.argv[2];
  if (!epDir) { console.error('用法: node prep_geo.mjs <episode_dir>'); process.exit(2); }
  const ep = JSON.parse(fs.readFileSync(path.join(epDir, 'episode.json'), 'utf8'));
  const outDir = path.join(epDir, 'geo');
  const cache = path.join(outDir, 'cache');
  fs.mkdirSync(outDir, { recursive: true });
  const geoPath = path.join(outDir, 'geo.json');
  if (process.argv.includes('--woods-masks')) {
    const cached = JSON.parse(fs.readFileSync(geoPath, 'utf8'));
    for (const area of cached.areas) {
      if (area.woodSlope && fs.existsSync(path.join(outDir, area.woodSlope))) continue;
      const source = ep.areas.find((entry) => entry.id === area.id);
      if (!source || source.z !== area.z) throw new Error(`高程区域 ${area.id} 已变化，请重新生成地理数据`);
      const grid = await mosaic(source, cache);
      if (!area.px || Object.keys(grid.px).some((key) => grid.px[key] !== area.px[key])) {
        throw new Error(`高程区域 ${area.id} 与缓存范围不一致，请重新生成地理数据`);
      }
      area.woodSlope = writeWoodSlope(outDir, source, grid, (source.bbox[1] + source.bbox[3]) / 2);
    }
    fs.writeFileSync(geoPath, JSON.stringify(cached));
    console.log('已更新林地坡面数据');
    return;
  }

  const areas = [];
  for (const a of ep.areas) {
    const t0 = Date.now();
    const { elev, W, H, px } = await mosaic(a, cache);
    const z = a.z;
    const latMid = (a.bbox[1] + a.bbox[3]) / 2;
    const name = `hs_${a.id}.png`;
    fs.writeFileSync(path.join(outDir, name), encodePNGGray(W, H, hillshade(elev, W, H, z, latMid)));
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < elev.length; i++) { if (elev[i] < mn) mn = elev[i]; if (elev[i] > mx) mx = elev[i]; }
    const mpp = 156543.03392 / 2 ** z;
    const contours = [];
    for (const lv of a.levels) {
      const tolDeg = (lv.tolPx ?? 0.6) * mpp / 111320;
      const lines = [];
      const lo = Math.floor(mn / lv.step) * lv.step + lv.step;
      for (let level = lo; level < mx; level += lv.step) {
        for (const ln of contourLines(elev, W, H, level, 6)) {
          const ll = ln.map(([x, y]) => [lonOf(x + px.x0, z), latOf(y + px.y0, z)]);
          const simp = dp(ll, tolDeg);
          if (simp.length >= 2) lines.push(simp.flatMap((p) => [+p[0].toFixed(5), +p[1].toFixed(5)]));
        }
      }
      contours.push({ step: lv.step, minZoom: lv.minZoom, lines });
      console.log(`  等高线 ${a.id} step=${lv.step}m: ${lines.length} 条`);
    }
    const bb = [lonOf(px.x0, z), latOf(px.y0 + px.h, z), lonOf(px.x0 + px.w, z), latOf(px.y0, z)].map((v) => +v.toFixed(6));
    const woodSlope = ep.atlas?.woods?.length ? writeWoodSlope(outDir, a, { elev, W, H }, latMid) : undefined;
    areas.push({ id: a.id, z, px, bbox: bb, hillshade: name, woodSlope, elev: [+mn.toFixed(1), +mx.toFixed(1)], contours });
    console.log(`区域 ${a.id} z=${z} ${W}x${H} 高程 ${mn.toFixed(0)}-${mx.toFixed(0)}m 用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }

  const bbox = ep.areas[0].bbox;
  const rivers = [];
  for (const rs of ep.riverSources || []) {
    const lines = clipLines(loadLines(rs), bbox, rs.margin ?? 0.4, rs.tol ?? 0.0004);
    rivers.push({ name: rs.name, cls: rs.cls || 'main', lines });
    console.log(`河流 ${rs.name}: ${lines.length} 段`);
  }
  for (const r of ep.rivers ? await fetchRivers(ep.rivers) : []) {
    const lines = clipLines(r.lines, bbox, ep.rivers.margin ?? 0.4, ep.rivers.tol ?? 0.0004);
    const same = rivers.find((x) => x.name === r.name);
    if (same) same.lines.push(...lines); else rivers.push({ name: r.name, cls: r.cls, lines });
    console.log(`河流 ${r.name}: ${lines.length} 段`);
  }

  let roads = [];
  if (ep.roads) {
    const rp = path.join(outDir, 'roads.json');
    if (fs.existsSync(rp)) { roads = JSON.parse(fs.readFileSync(rp, 'utf8')); console.log(`道路 ${roads.length} 条（缓存）`); }
    else { roads = await fetchRoads(ep.roads.bbox); fs.writeFileSync(rp, JSON.stringify(roads)); }
  }

  const geo = { areas, rivers, roads, places: ep.places || [] };
  fs.writeFileSync(geoPath, JSON.stringify(geo));
  console.log(`写出 ${geoPath} ${(fs.statSync(geoPath).size / 1e6).toFixed(1)} MB`);
}

if (process.argv[1] && import.meta.url === new URL('file:///' + process.argv[1].replace(/\\/g, '/')).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
