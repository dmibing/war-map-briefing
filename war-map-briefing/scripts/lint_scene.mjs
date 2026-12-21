#!/usr/bin/env node
// 场景数据自检：node lint_scene.mjs <episode_dir>
// 查渲染前就能发现的错：时间轴倒挂、字幕超宽、坐标出图、番号被字幕挡住、示意内容没标示意
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const optArg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const epDir = path.resolve(argv[0] || '');
const sceneFile = optArg('--scene', 'scene.json');
if (!fs.existsSync(path.join(epDir, sceneFile))) { console.error('用法: node lint_scene.mjs <episode_dir> [--scene scene.json]（目录里要有场景文件）'); process.exit(2); }
const S = JSON.parse(fs.readFileSync(path.join(epDir, sceneFile), 'utf8'));
const geoPath = path.join(epDir, S.geo || 'geo/geo.json');
const GEO = fs.existsSync(geoPath) ? JSON.parse(fs.readFileSync(geoPath, 'utf8')) : null;
const errors = [], warns = [];
const err = (m) => errors.push(m), warn = (m) => warns.push(m);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const { w: W, h: H, fps, duration } = S;
const bbox = GEO ? GEO.areas[0].bbox : null;
const inBox = (p, m = 0.3) => !bbox || (p[0] >= bbox[0] - m && p[0] <= bbox[2] + m && p[1] >= bbox[1] - m && p[1] <= bbox[3] + m);
const pt = (p) => Array.isArray(p) && p.length >= 2 && num(p[0]) && num(p[1]);

if (!(W > 0 && H > 0)) err('w / h 必须是正数');
if (!(fps >= 1 && fps <= 60)) err('fps 需在 1–60 之间');
if (!(duration > 0)) err('duration 必须是正数');
if (!GEO) warn('还没有 ' + (S.geo || 'geo/geo.json') + '：先跑 prep_geo.mjs，本轮跳过坐标与河道检查');

// 镜头
const cam = S.camera || [];
if (cam.length < 2) err('camera 至少要两个关键帧');
for (let i = 0; i < cam.length; i++) {
  const k = cam[i];
  if (!num(k.t) || !pt(k.center) || !num(k.zoom)) { err('camera[' + i + '] 需要 t / center / zoom'); continue; }
  if (i && k.t <= cam[i - 1].t) err('camera 关键帧时间必须递增：camera[' + i + '].t=' + k.t);
  if (k.zoom < 3 || k.zoom > 18) err('camera[' + i + '].zoom=' + k.zoom + ' 超出 3–18');
  if (!inBox(k.center, 0)) err('camera[' + i + '] 的中心 ' + k.center + ' 在底图范围外');
  if (k.ease && !['io', 'linear', 'out', 'in'].includes(k.ease)) err('camera[' + i + '].ease=' + k.ease + ' 不认识');
}
if (cam.length && cam[0].t !== 0) err('camera 第一个关键帧的 t 必须是 0');
if (cam.length && cam[cam.length - 1].t < duration - 0.01) err('camera 最后一个关键帧的 t（' + cam[cam.length - 1].t + '）要 ≥ duration（' + duration + '），否则结尾会停在半路');

// 投影（与 paper.js 同一套公式），用来判断元素会不会被字幕挡住
const worldSize = (z) => 256 * 2 ** z;
const merc = (lon, lat, z) => { const s = worldSize(z), la = lat * Math.PI / 180; return [(lon + 180) / 360 * s, (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * s]; };
const easeIO = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const EASE = { io: easeIO, linear: (x) => x, out: (x) => 1 - Math.pow(1 - x, 3), in: (x) => x * x * x };
function camState(t) {
  let i = 0;
  while (i < cam.length - 2 && t > cam[i + 1].t) i++;
  const a = cam[i], b = cam[i + 1] || a;
  if (!a || !b) return null;
  const u = b === a ? 0 : (EASE[b.ease || 'io'] || easeIO)(Math.max(0, Math.min(1, (t - a.t) / ((b.t - a.t) || 1e-9))));
  const z = a.zoom + (b.zoom - a.zoom) * u;
  const [cx, cy] = merc(a.center[0] + (b.center[0] - a.center[0]) * u, a.center[1] + (b.center[1] - a.center[1]) * u, z);
  return { z, cx, cy };
}
function project(t, p) {
  const c = camState(t);
  if (!c) return null;
  const [x, y] = merc(p[0], p[1], c.z);
  return [x - c.cx + W / 2, y - c.cy + H / 2];
}
const textW = (s, size) => [...s].reduce((a, ch) => a + (/[\u0000-\u007f]/.test(ch) ? (ch === ' ' ? 0.3 : 0.56) : 1) * size, 0);

// 字幕
const caps = (S.captions || []).map((c, i) => ({ ...c, i })).sort((a, b) => a.t0 - b.t0);
for (const c of caps) {
  if (!(num(c.t0) && num(c.t1) && c.t0 < c.t1)) { err('captions[' + c.i + '] 的 t0 / t1 不合法'); continue; }
  if (c.t0 < 0 || c.t1 > duration + 0.01) err('captions[' + c.i + '] 超出片长');
  if (!Array.isArray(c.lines) || !c.lines.length || c.lines.length > 3) { err('captions[' + c.i + '] 需要 1–3 行'); continue; }
  const size = c.size || 62;
  for (const ln of c.lines) {
    const w = textW(ln, size);
    if (w > W * 0.92) err('字幕「' + ln + '」约 ' + Math.round(w) + 'px，超过画面宽度的 92%：拆行或调小 size');
  }
  for (const h of c.hl || []) if (!c.lines.some((ln) => ln.includes(h))) err('captions[' + c.i + '] 的 hl「' + h + '」不在任何一行里');
}
for (let i = 1; i < caps.length; i++) if (caps[i].t0 < caps[i - 1].t1) err('字幕时间重叠：' + caps[i - 1].i + ' 与 ' + caps[i].i);
if (!caps.length) warn('没有字幕：口播全靠字幕，片子里没有字幕等于没有讲解');

// 时间戳与图例
const ts = S.timestamp || [];
for (let i = 0; i < ts.length; i++) {
  if (!(num(ts[i].t0) && num(ts[i].t1) && ts[i].t0 < ts[i].t1)) err('timestamp[' + i + '] 的 t0 / t1 不合法');
  if (i && ts[i].t0 < ts[i - 1].t1) err('timestamp 时间重叠：' + (i - 1) + ' 与 ' + i);
  if (i === 0 && ts[i].t0 > 0.01) warn('timestamp[0] 不是从 0 开始，开头几秒左上角没有时间');
  if (ts[i].text && textW(ts[i].text, 46) > W * 0.55) err('时间戳「' + ts[i].text + '」太宽，会撞上右上角图例');
}
if (S.legend && !(Array.isArray(S.legend.items) && S.legend.items.length)) err('legend.items 不能为空');

// 元素
const TYPES = {
  arrow: ['path', 't0'], unit: ['label', 't0'], card: ['at', 'title', 'lines', 't0'], pulse: ['at', 't0'], riverGlow: ['name', 't0'], mark: ['at', 'text', 't0'],
  squad: ['faction', 'at', 't0'], trench: ['faction', 'path', 't0'], artillery: ['faction', 'at', 't0'], bridge: ['from', 'to', 't0'], wall: ['owner', 'at', 't0'], smoke: ['at', 't0'],
};
const FACTION_REQUIRED = ['squad', 'trench', 'artillery'];
const FACTIONS = ['red', 'blue', 'dark'];
const els = S.elements || [];
const boxes = [];
for (const [i, e] of els.entries()) {
  const need = TYPES[e.type];
  if (!need) { err('elements[' + i + '] 的 type=' + e.type + ' 不认识'); continue; }
  for (const k of need) if (e[k] === undefined || e[k] === null || e[k] === '') { err('elements[' + i + ']（' + e.type + '）缺 ' + k); }
  if (!num(e.t0)) { err('elements[' + i + ']（' + e.type + '）缺 t0'); continue; }
  for (const k of ['t1', 't2']) if (e[k] !== undefined && !(num(e[k]) && e[k] > e.t0)) err('elements[' + i + ']（' + e.type + '）的 ' + k + ' 必须大于 t0');
  if (e.faction !== undefined && !FACTIONS.includes(e.faction)) warn('elements[' + i + '] 的 faction=' + e.faction + ' 不在 red / blue / dark 里，会按 dark 画');
  if (FACTION_REQUIRED.includes(e.type) && !FACTIONS.includes(e.faction)) err('elements[' + i + ']（' + e.type + '）必须写明 faction（red / blue / dark）：阵营不能靠默认色，标错阵营比不画更糟');
  if (e.type === 'wall') {
    if (!FACTIONS.includes(e.owner)) err('elements[' + i + ']（wall）的 owner 必须是 red / blue / dark');
    if (e.fallenTo !== undefined) {
      if (!FACTIONS.includes(e.fallenTo)) err('elements[' + i + ']（wall）的 fallenTo 必须是 red / blue / dark');
      if (!num(e.stateAt) || e.stateAt <= e.t0) err('elements[' + i + ']（wall）写了 fallenTo 就要给 stateAt（大于 t0 的失守时刻）');
    }
  }
  if (e.type === 'squad' || e.type === 'artillery') {
    if (e.target !== undefined && !(pt(e.target) && inBox(e.target))) err('elements[' + i + ']（' + e.type + '）的 target ' + JSON.stringify(e.target) + ' 在底图范围外');
    if (e.count !== undefined && !(Number.isInteger(e.count) && e.count >= 1 && e.count <= 24)) warn('elements[' + i + ']（squad）的 count 建议写 1–24 的整数');
    if (e.formation !== undefined && !['line', 'wedge', 'column'].includes(e.formation)) warn('elements[' + i + ']（squad）的 formation=' + e.formation + ' 不认识，会按 line 画');
    if (e.style !== undefined && !['flag', 'dot', 'figure'].includes(e.style)) warn('elements[' + i + ']（squad）的 style=' + e.style + ' 不认识，会按 flag 画');
  }
  if (e.type === 'bridge') {
    if (e.build !== undefined && !(num(e.build) && e.build > 0)) err('elements[' + i + ']（bridge）的 build 必须是正数秒');
    if (GEO && pt(e.from) && pt(e.to)) {
      const mid = [(e.from[0] + e.to[0]) / 2, (e.from[1] + e.to[1]) / 2];
      let near = Infinity;
      for (const r of GEO.rivers || []) for (const ln of r.lines || []) for (let k = 0; k + 1 < ln.length; k += 2) { const d = Math.hypot(ln[k] - mid[0], ln[k + 1] - mid[1]); if (d < near) near = d; }
      if (near > 0.03) warn('浮桥中点离最近的河道 ' + near.toFixed(3) + ' 度，看着不像架在河上：检查 from / to');
    }
  }
  const pts = e.type === 'arrow' || e.type === 'trench' ? e.path : (e.type === 'unit' || e.type === 'squad') && e.move ? e.move.path : e.type === 'bridge' ? [e.from, e.to] : e.at ? [e.at] : [];
  if (e.type === 'arrow' && (!Array.isArray(e.path) || e.path.length < 2)) err('elements[' + i + ']（arrow）的 path 至少两个点');
  if (e.type === 'unit' && e.move && !(num(e.move.t0) && num(e.move.t1) && e.move.t0 < e.move.t1)) err('elements[' + i + ']（unit）的 move.t0 / move.t1 不合法');
  for (const p of pts) if (!pt(p) || !inBox(p)) err('elements[' + i + ']（' + e.type + '）的坐标 ' + JSON.stringify(p) + ' 在底图范围外');
  if (e.type === 'riverGlow' && GEO && !GEO.rivers.some((r) => r.name === e.name)) err('riverGlow 找不到河流「' + e.name + '」，geo.json 里有：' + GEO.rivers.map((r) => r.name).join('、'));
  if (e.type === 'card' && (!Array.isArray(e.lines) || !e.lines.length)) err('elements[' + i + ']（card）的 lines 不能为空');
  if (e.type === 'unit' || e.type === 'card') boxes.push({ name: e.type === 'unit' ? '番号「' + e.label + '」' : '信息卡「' + e.title + '」', at: e.type === 'unit' && e.move ? e.move.path[e.move.path.length - 1] : e.at, t0: e.t0, t1: e.t1 ?? duration, hw: e.type === 'unit' ? textW(e.label, e.size || 28) / 2 + 24 : 0, hh: e.type === 'unit' ? 34 + (e.sub ? 46 : 0) : 0, path: e.type === 'unit' && e.move ? e.move.path : null, move: e.move || null });
}
for (const [i, x] of (S.explosions || []).entries()) {
  if (!num(x.t) || !pt(x.at)) err('explosions[' + i + '] 需要 t 与 at');
  else if (!inBox(x.at)) err('explosions[' + i + '] 的坐标在底图范围外');
}
if (S.end && !(num(S.end.t0) && S.end.t0 < duration)) err('end.t0 必须小于 duration');

// 番号 / 信息卡会不会被字幕带挡住
const capY = S.captionY || 1250;
for (const b of boxes) {
  for (const c of caps) {
    const a = Math.max(b.t0, c.t0), z = Math.min(b.t1, c.t1);
    if (z <= a || !b.at) continue;
    const size = c.size || 62;
    const rects = c.lines.map((ln, i) => ({ x0: W / 2 - textW(ln, size) / 2 - 10, x1: W / 2 + textW(ln, size) / 2 + 10, y0: capY + i * size * 1.3 - size * 0.55, y1: capY + i * size * 1.3 + size * 0.55 }));
    for (let t = a; t <= z; t += 0.25) {
      let p = b.at;
      if (b.path) { const f = easeIO(Math.max(0, Math.min(1, (t - b.move.t0) / ((b.move.t1 - b.move.t0) || 1e-9)))); const seg = Math.min(b.path.length - 2, Math.floor(f * (b.path.length - 1))); const k = f * (b.path.length - 1) - seg; p = [b.path[seg][0] + (b.path[seg + 1][0] - b.path[seg][0]) * k, b.path[seg][1] + (b.path[seg + 1][1] - b.path[seg][1]) * k]; }
      const s = project(t, p);
      if (!s) continue;
      if (rects.some((r) => s[0] + b.hw > r.x0 && s[0] - b.hw < r.x1 && s[1] + b.hh > r.y0 && s[1] - 34 < r.y1)) { warn(b.name + ' 在 ' + t.toFixed(2) + 's（画面 ' + Math.round(s[0]) + ',' + Math.round(s[1]) + '）落进字幕带，会被字幕压住'); break; }
    }
  }
}

// 小人 / 炮位的阵营要和同一时段最近的番号牌一致，防止标反
{
  const units = els.filter((u) => u.type === 'unit' && FACTIONS.includes(u.faction) && (u.at || (u.move && u.move.path)));
  for (const [i, e] of els.entries()) {
    if (!['squad', 'artillery'].includes(e.type) || !FACTIONS.includes(e.faction)) continue;
    let best = null, bd = 1e9;
    for (const u of units) {
      const ua = u.move ? u.move.path[u.move.path.length - 1] : u.at;
      if (!((e.t1 ?? duration) > u.t0 && (u.t1 ?? duration) > e.t0)) continue;
      const d = Math.hypot(ua[0] - e.at[0], ua[1] - e.at[1]);
      if (d < bd) { bd = d; best = u; }
    }
    if (best && bd < 0.08 && best.faction !== e.faction) warn('elements[' + i + ']（' + e.type + '）是 ' + e.faction + '，但同一时段最近的番号「' + best.label + '」是 ' + best.faction + '：确认阵营有没有标反');
  }
}

// 地名是否在成片里完整出现过（与 paper.js 的 drawPlaces 同一套规则：zoom 阈值、相邻避让、HUD 遮挡）
if (GEO && Array.isArray(GEO.places) && GEO.places.length && cam.length >= 2) {
  const PL = { city: [30, 5], town: [24, 4], ferry: [24, 4], pass: [24, 4], tactical: [26, 5], river: [26, 0] };
  const lg = S.legend;
  const tEnd = S.end ? Math.min(duration, S.end.t0) : duration;
  const stat = new Map(GEO.places.map((p) => [p.name, { ok: false, why: {} }]));
  for (let t = 0; t <= tEnd; t += 0.25) {
    const c = camState(t);
    if (!c) continue;
    const hud = [];
    const ts = (S.timestamp || []).find((x) => t >= x.t0 && t < x.t1);
    if (ts) hud.push([46, 68, 46 + Math.max(textW(ts.text || '', 46), textW(S.watermark || '', 21)) + 12, 176]);
    if (lg && t >= lg.t0 && t <= (lg.t1 ?? Infinity)) {
      const lw = Math.max(...lg.items.map((it) => textW(it.label, 24) + (it.strength ? textW(it.strength, 24) + 14 : 0))) + 110;
      hud.push([W - lw - 40, 72, W - 40, 72 + 32 + lg.items.length * 42]);
    }
    for (const cp of caps) {
      if (t < cp.t0 || t >= cp.t1) continue;
      const size = cp.size || 62;
      cp.lines.forEach((ln, i) => hud.push([W / 2 - textW(ln, size) / 2 - 10, capY + i * size * 1.3 - size * 0.55, W / 2 + textW(ln, size) / 2 + 10, capY + i * size * 1.3 + size * 0.55]));
    }
    const placed = [];
    for (const p of GEO.places) {
      const st = stat.get(p.name);
      const note = (r) => { st.why[r] = (st.why[r] || 0) + 1; };
      if (c.z < (p.minZoom || 0)) { note('镜头 zoom 不够，minZoom=' + p.minZoom); continue; }
      const s = project(t, p.at);
      if (!s) continue;
      const [x, y] = s;
      if (x < -80 || x > W + 80 || y < -40 || y > H + 40) { note('在画面外'); continue; }
      const [fs0, r0] = PL[p.cls] || PL.town;
      const fs = fs0 * (p.cls === 'city' ? Math.max(0.85, Math.min(1.25, 1 + (c.z - 9) * 0.06)) : 1);
      const rx = x + (r0 + 6), ry = y - fs * 0.62;
      const box = [rx - 4, ry - 4, rx + textW(p.name, fs) + 4, ry + fs * 1.24 + 4 + (p.note ? 24 : 0)];
      if (placed.some((b) => !(b[2] < box[0] || b[0] > box[2] || b[3] < box[1] || b[1] > box[3]))) { note('被相邻地名挤掉'); continue; }
      placed.push(box);
      if (box[0] < 0 || box[1] < 0 || box[2] > W || box[3] > H) { note('贴画面边缘被裁'); continue; }
      if (hud.some((h) => !(h[2] < box[0] || h[0] > box[2] || h[3] < box[1] || h[1] > box[3]))) { note('被时间戳 / 图例 / 字幕盖住'); continue; }
      st.ok = true;
    }
  }
  for (const [name, st] of stat) {
    if (st.ok) continue;
    warn('地名「' + name + '」整片里从未完整出现在画面内（' + (Object.keys(st.why).join('、') || '从未进入画面') + '）：调镜头或 minZoom，或从 places 里删掉并同步 sources.md 的地名清单');
  }
}

// 示意与出处
const schematic = els.some((e) => ['unit', 'arrow', 'mark', 'squad', 'trench', 'artillery'].includes(e.type));
if (schematic && !String(S.watermark || '').includes('示意')) err('画面里有番号 / 箭头 / 标注，watermark 必须带「示意」二字');
if (!fs.existsSync(path.join(epDir, 'sources.md'))) warn('单集目录里没有 sources.md：上屏的每条事实都要能回溯到出处表');

for (const m of warns) console.log('  警告  ' + m);
for (const m of errors) console.log('  错误  ' + m);
console.log(errors.length ? '场景自检未通过：' + errors.length + ' 个错误，' + warns.length + ' 个警告' : '场景自检通过' + (warns.length ? '（' + warns.length + ' 个警告）' : ''));
process.exitCode = errors.length ? 1 : 0;
