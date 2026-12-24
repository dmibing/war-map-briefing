// paper.js — 纸质作战地图推演引擎（纯 Canvas 2D，零依赖）
// 由 render.mjs 通过 CDP 驱动：window.renderFrame(t) 画一帧，window.grab() 返回 JPEG dataURL
'use strict';
import { annotationFree as noAnnotationOverlap, battleBox, battleBoxFits, planBattleCards } from './lib/battle-layout.mjs';
const Q = new URLSearchParams(location.search);
const W = +(Q.get('w') || 1080), H = +(Q.get('h') || 1920);
const K = W / 1080;
const cv = document.getElementById('c');
cv.width = W; cv.height = H;
const ctx = cv.getContext('2d');
const FONT = '"Noto Sans SC","Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';
const STYLE = {
  paper: '#F4F2EC', ink: '#16181C', hl: '#D0021B',
  river: '#2E7BE6', riverMajor: '#1F5FC4',
  contour: 'rgba(22,24,28,0.26)', contourIdx: 'rgba(22,24,28,0.44)',
  road: 'rgba(40,40,40,0.5)', rail: 'rgba(40,40,40,0.65)',
  card: 'rgba(18,22,30,0.93)', halo: 'rgba(244,242,236,0.92)',
};
const FAC = { red: { color: '#C8102E' }, blue: { color: '#1E5FD8' }, dark: { color: '#2B2F36' } };
const ATLAS = {
  paper: '#EEE7D7', ink: '#292A23', dark: '#202621', light: '#FFF3D8',
  accent: '#EFC080', secondary: '#D5C6A9', red: '#A83A36', blue: '#275B78',
};

let S, GEO, AREAS = [], PLACES = [], CAM = null, VB = null, TEX = null, REGIONAL_WATER = null;
let RELIEF = null, WOOD_TEXTURES = [];
let FRAME_BOXES = [];
const BATTLE_FLAGS = new Map();
const BATTLE_PLANS = new Map();
const BATTLE_CARD_SIZES = new Map();
let battlePlanning = null;
window.layoutWarnings = [];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const E = (t, a, b) => clamp((t - a) / ((b - a) || 1e-9), 0, 1);
const easeIO = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const EZ = { io: easeIO, linear: (x) => x, out: easeOut, in: (x) => x * x * x };
const cinematic = () => S.presentation === 'cinematic';
const atlasY = (y) => y + (S.hudTopInset ?? 0);
const factionColor = (faction) => S.factionColors?.[faction] ?? (cinematic() ? ATLAS[faction] || ATLAS.dark : (FAC[faction] || FAC.dark).color);
const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const esc = (s) => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');

const worldSize = (z) => 256 * 2 ** z;
function merc(lon, lat, z) {
  const s = worldSize(z), la = lat * Math.PI / 180;
  return [(lon + 180) / 360 * s, (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * s];
}
function P(lon, lat) {
  const s = CAM.s, la = lat * Math.PI / 180;
  return [(lon + 180) / 360 * s - CAM.cx + W / 2, (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * s - CAM.cy + H / 2];
}
function unproj(x, y) {
  const s = CAM.s, wx = x - W / 2 + CAM.cx, wy = y - H / 2 + CAM.cy;
  return [wx / s * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * wy / s))) * 180 / Math.PI];
}
function camAt(t) {
  const Kf = S.camera; let i = 0;
  while (i < Kf.length - 2 && t > Kf[i + 1].t) i++;
  const a = Kf[i], b = Kf[i + 1] || a;
  const u = b === a ? 0 : (EZ[b.ease || 'io'] || easeIO)(E(t, a.t, b.t));
  const L = (x, y) => x + (y - x) * u;
  // zoom 是含渲染缩放的实际 zoom（决定取景范围）；zl 是场景里的逻辑 zoom，用来判断地名 / 等高线的显示阈值，
  // 这样 0.5 倍预览与全尺寸成片显示同样的内容，不会因为缩放而少画地名。
  return { lon: L(a.center[0], b.center[0]), lat: L(a.center[1], b.center[1]), zoom: L(a.zoom, b.zoom) + Math.log2(K), zl: L(a.zoom, b.zoom) };
}
function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function text(str, x, y, o = {}) {
  const size = (o.size || 28) * K;
  ctx.font = (o.weight || 700) + ' ' + Math.round(size) + 'px ' + FONT;
  ctx.textAlign = o.align || 'left'; ctx.textBaseline = o.baseline || 'middle';
  if (o.halo !== null) { ctx.lineJoin = 'round'; ctx.lineWidth = (o.haloW || 5) * K; ctx.strokeStyle = o.halo || STYLE.halo; ctx.strokeText(str, x, y); }
  ctx.fillStyle = o.color || STYLE.ink; ctx.fillText(str, x, y);
  return ctx.measureText(str).width;
}

function makeTexture() {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); const rnd = mulberry32(20251221);
  const id = g.createImageData(W, H); const d = id.data;
  for (let i = 0; i < d.length; i += 4) { const v = rnd(); d[i] = d[i + 1] = d[i + 2] = v < 0.5 ? 0 : 255; d[i + 3] = Math.round(Math.abs(v - 0.5) * 16); }
  g.putImageData(id, 0, 0);
  const vg = g.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.75);
  vg.addColorStop(0, 'rgba(60,50,30,0)'); vg.addColorStop(1, 'rgba(60,50,30,0.10)');
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
  return c;
}

function areaRect(a) { const p0 = P(a.bbox[0], a.bbox[3]), p1 = P(a.bbox[2], a.bbox[1]); return [p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]]; }
function inView(b) { return !(b[2] < VB[0] || b[0] > VB[2] || b[3] < VB[1] || b[1] > VB[3]); }

function drawPaper() {
  ctx.fillStyle = cinematic() ? ATLAS.paper : S.presentation === 'briefing' ? '#FCFBF7' : STYLE.paper;
  ctx.fillRect(0, 0, W, H);
  if (TEX) ctx.drawImage(TEX, 0, 0);
}
function clipOutTactical() {
  const rects = AREAS.slice(1).map(areaRect).filter((r) => r[2] > 0);
  if (!rects.length) return;
  ctx.beginPath(); ctx.rect(0, 0, W, H);
  for (const q of rects) ctx.rect(q[0], q[1], q[2], q[3]);
  ctx.clip('evenodd');
}
function drawHillshade() {
  if (cinematic()) {
    const layer = RELIEF.getContext('2d');
    layer.clearRect(0, 0, W, H);
    for (const area of AREAS) {
      if (inView(area.bbox)) layer.drawImage(area.relief ?? area.img, ...areaRect(area));
    }
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.55 + 0.14 * E(CAM.zl, S.detailZoom - 1.8, S.detailZoom);
    ctx.drawImage(RELIEF, 0, 0);
    ctx.restore();
    return;
  }
  for (let pass = 0; pass < 2; pass++) {
    for (const a of AREAS) {
      const isBase = a === AREAS[0];
      if ((pass === 0) !== isBase || !inView(a.bbox)) continue;
      const r = areaRect(a);
      ctx.save();
      if (isBase) clipOutTactical();
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = S.presentation === 'briefing' ? 0.17 + 0.24 * E(CAM.zl, S.detailZoom - 1.3, S.detailZoom) : 0.55;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(a.img, r[0], r[1], r[2], r[3]);
      ctx.restore();
    }
  }
}
function featherRelief(image) {
  const tile = document.createElement('canvas');
  tile.width = image.naturalWidth; tile.height = image.naturalHeight;
  const layer = tile.getContext('2d');
  layer.drawImage(image, 0, 0);
  layer.globalCompositeOperation = 'destination-in';
  // 详图和底图先融合阴影，再一并叠到纸面，避免双重变暗和方形拼缝。
  for (const [dx, dy] of [[tile.width, 0], [0, tile.height]]) {
    const edge = layer.createLinearGradient(0, 0, dx, dy);
    edge.addColorStop(0, 'transparent'); edge.addColorStop(0.13, 'white');
    edge.addColorStop(0.87, 'white'); edge.addColorStop(1, 'transparent');
    layer.fillStyle = edge; layer.fillRect(0, 0, tile.width, tile.height);
  }
  return tile;
}
function strokeLines(lines, cull) {
  const s = CAM.s, ox = CAM.cx - W / 2, oy = CAM.cy - H / 2;
  ctx.beginPath();
  for (const ln of lines) {
    const L = ln.c;
    if (cull && (ln.x2 < VB[0] || ln.x1 > VB[2] || ln.y2 < VB[1] || ln.y1 > VB[3])) continue;
    for (let i = 0; i < L.length; i += 2) {
      const la = L[i + 1] * Math.PI / 180;
      const x = (L[i] + 180) / 360 * s - ox;
      const y = (1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2 * s - oy;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}
function drawContours() {
  for (let pass = 0; pass < 2; pass++) {
    for (const a of AREAS) {
      const isBase = a === AREAS[0];
      if ((pass === 0) !== isBase || !inView(a.bbox)) continue;
      ctx.save();
      if (isBase && !cinematic()) clipOutTactical();
      for (const g of a.groups) {
        if (CAM.zl < g.minZoom) continue;
        ctx.lineWidth = (g.index ? 1.6 : 1.0) * K; ctx.strokeStyle = g.index ? STYLE.contourIdx : STYLE.contour;
        if (S.presentation === 'briefing') ctx.globalAlpha = (g.index ? 0.28 : 0.08) + 0.52 * E(CAM.zl, S.detailZoom - 0.9, S.detailZoom);
        if (cinematic()) {
          ctx.strokeStyle = g.index ? '#766244' : '#91744D';
          ctx.globalAlpha = (g.index ? 0.20 : 0.075) * easeOut(E(CAM.zl, g.minZoom, g.minZoom + 0.4));
        }
        strokeLines(g.lines, true);
      }
      ctx.restore();
    }
  }
}
function buildWaterPath(lines, close) {
  const p = new Path2D();
  for (const coords of lines) {
    p.moveTo(coords[0], coords[1]);
    for (let i = 2; i < coords.length; i += 2) p.lineTo(coords[i], coords[i + 1]);
    if (close) p.closePath();
  }
  return p;
}

function drawRegionalWater() {
  if (!REGIONAL_WATER) return;
  ctx.save();
  ctx.setTransform(CAM.s, 0, 0, CAM.s, W / 2 - CAM.cx, H / 2 - CAM.cy);
  ctx.strokeStyle = '#729EAE';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = (CAM.zl < 10 ? 3.6 : 2.2) * K / CAM.s;
  ctx.stroke(REGIONAL_WATER.rivers);
  ctx.fillStyle = '#ACCBD5';
  ctx.fill(REGIONAL_WATER.water);
  ctx.restore();
}

function drawRivers() {
  for (const r of GEO.rivers) {
    const lines = r.lines.map((L) => ({ c: L }));
    const w = (r.cls === 'major' ? 4.2 : 3.0) * K * Math.pow(2, (CAM.zl - 9) * 0.35);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = w + 3 * K; strokeLines(lines, false);
    ctx.strokeStyle = cinematic() ? (r.cls === 'major' ? '#4B7382' : '#7196A0') : (r.cls === 'major' ? STYLE.riverMajor : STYLE.river);
    ctx.lineWidth = w; strokeLines(lines, false);
  }
}
function drawRoads() {
  if (!GEO.roads || !GEO.roads.length) return;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = STYLE.road; ctx.lineWidth = 1.1 * K; strokeLines(GEO.roads.filter((r) => r.cls !== 'rail').map((r) => ({ c: r.line })), false);
  ctx.strokeStyle = STYLE.rail; ctx.lineWidth = 1.6 * K; ctx.setLineDash([10 * K, 6 * K]);
  strokeLines(GEO.roads.filter((r) => r.cls === 'rail').map((r) => ({ c: r.line })), false);
  ctx.setLineDash([]);
}
const PL = { city: { size: 30, r: 5 }, town: { size: 24, r: 4 }, ferry: { size: 24, r: 4 }, pass: { size: 24, r: 4 }, tactical: { size: 26, r: 5 }, river: { size: 26, r: 0 } };
function atlasPath(points) {
  ctx.beginPath();
  points.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
}

function drawAtlasControlZones(t) {
  const labels = [];
  for (const zone of S.elements || []) {
    if (zone.type !== 'controlZone' || t < zone.t0 || t >= zone.t1) continue;
    const points = zone.path.map((p) => P(...p));
    const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
    const left = Math.max(0, Math.min(...xs)), right = Math.min(W, Math.max(...xs));
    const top = Math.max(0, Math.min(...ys)), bottom = Math.min(H, Math.max(...ys));
    if (right <= left || bottom <= top) continue;
    const color = factionColor(zone.faction);
    const fade = easeOut(E(t, zone.t0, zone.t0 + 0.67)) * (1 - E(t, zone.t1 - 0.25, zone.t1));
    ctx.save();
    atlasPath(points); ctx.closePath();
    const occupied = zone.status === 'occupied';
    ctx.globalAlpha = fade * (occupied ? 0.30 : 0.19);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = (occupied ? 2.4 : 1.8) * K;
    ctx.globalAlpha = fade * (occupied ? 0.62 : 0.42);
    ctx.beginPath();
    const spacing = (occupied ? 11 : 15) * K;
    const height = bottom - top;
    for (let x = Math.floor((left - height) / spacing) * spacing; x <= right + height; x += spacing) {
      ctx.moveTo(x, top);
      ctx.lineTo(x + height, bottom);
    }
    ctx.stroke();
    // 内缘再压一圈同色晕边：远景也能一眼分出哪块地是谁的
    ctx.globalAlpha = fade * (occupied ? 0.36 : 0.24);
    ctx.lineWidth = 18 * K;
    atlasPath(points); ctx.closePath();
    ctx.stroke();
    ctx.restore();

    atlasPath(points); ctx.closePath();
    ctx.globalAlpha = fade * 0.88;
    ctx.setLineDash([10 * K, 6 * K]);
    ctx.strokeStyle = '#F8F1E2';
    ctx.lineWidth = 6 * K;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 3 * K;
    ctx.stroke();
    ctx.setLineDash([]);

    const labelY = Math.max(atlasY(263) * K, top - 13 * K);
    if (labelY < Math.min(bottom - 10 * K, 1310 * K)) {
      ctx.font = '700 ' + Math.round(24 * K) + 'px ' + FONT;
      const width = ctx.measureText(zone.name).width + 26 * K;
      const gap = 12 * K;
      const inset = 36 * K;
      let labelX = clamp((left + right) / 2, width / 2 + inset, W - width / 2 - inset);
      if (occupied && right + gap + width < W - inset) labelX = right + gap + width / 2;
      else if (occupied && left - gap - width > inset) labelX = left - gap - width / 2;
      labels.push({ name: zone.name, x: labelX, y: labelY, width, color, fade });
    }
    ctx.restore();
  }
  return labels;
}

function drawAtlasControlLabels(labels) {
  // 区域文字在箭头和战斗特效之后绘制，避免被行动标识盖住。
  for (const { name, x, y, width, color, fade } of labels) {
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.fillStyle = '#FAF4E8';
    roundRect(ctx, x - width / 2, y - 20 * K, width, 40 * K, 6 * K);
    ctx.fill();
    text(name, x, y, { size: 24, color, align: 'center', halo: null });
    ctx.restore();
  }
}

function drawGateTower(x, y, scale, form) {
  ctx.save();
  ctx.translate(x, y - 5 * scale);
  ctx.scale(scale, scale);
  if (form === 'fortress') {
    ctx.fillStyle = '#A99074';
    ctx.strokeStyle = '#59483B';
    ctx.lineWidth = 1.5;
    for (const side of [-1, 1]) {
      ctx.fillRect(side * 29 - 11, -12, 22, 13);
      ctx.strokeRect(side * 29 - 11, -12, 22, 13);
      for (const tooth of [-8, 0, 8]) ctx.fillRect(side * 29 + tooth - 2, -15, 4, 3);
    }
    ctx.scale(1.13, 1.07);
  }
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#4D4236';
  ctx.lineWidth = 1.6;
  ctx.fillStyle = 'rgba(52,42,24,0.18)';
  ctx.beginPath(); ctx.ellipse(8, 3, 29, 6, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#BBA38A';
  ctx.beginPath();
  ctx.moveTo(-23, 0); ctx.lineTo(23, 0); ctx.lineTo(19, -19); ctx.lineTo(-19, -19); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#4A3934';
  ctx.beginPath(); ctx.moveTo(-5, 0); ctx.lineTo(-5, -6); ctx.arc(0, -6, 5, Math.PI, 0);
  ctx.lineTo(5, 0); ctx.fill();
  ctx.fillStyle = '#99785E';
  for (let i = -3; i <= 3; i++) ctx.fillRect(i * 5.5 - 2, -22, 4, 4);
  ctx.fillStyle = '#9B5542';
  ctx.fillRect(-13, -33, 26, 13);
  ctx.fillStyle = '#E5BE83';
  for (let i = -1; i <= 1; i++) ctx.fillRect(i * 7 - 1.6, -31, 3.2, 7);
  for (const [width, peak] of [[23, -35], [15, -45]]) {
    ctx.fillStyle = '#35423E';
    ctx.beginPath(); ctx.moveTo(-width, peak + 8);
    ctx.quadraticCurveTo(-width * 0.61, peak + 10, -5, peak);
    ctx.lineTo(5, peak); ctx.quadraticCurveTo(width * 0.61, peak + 10, width, peak + 8);
    ctx.quadraticCurveTo(width * 0.93, peak + 13, 0, peak + 12);
    ctx.quadraticCurveTo(-width * 0.93, peak + 13, -width, peak + 8);
    ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

function cityIconScale(place) {
  return K * (0.68 + 0.72 * E(CAM.zl, 9, 12.2)) * (place.cityStyle === 'walled' ? 1.12 : 1);
}
function cityIconHalf(place) { return 36 * cityIconScale(place); }
const CITY_WALL = [[-29, -17], [23, -22], [29, 17], [-23, 22]];
const CITY_ROOFS = [
  [-17, -9, 11, 4.5, -0.20, '#736D62'], [-11, -13, 8.6, 3.7, -0.16, '#82786B'],
  [-7, -7.2, 7.8, 4, -0.09, '#7E7468'], [-19, -3, 5.6, 3, -0.21, '#8B7D6B'],
  [11, -11, 10.7, 4.6, 0.14, '#6D655B'], [16.5, -5.6, 8.4, 3.3, 0.20, '#82776A'],
  [2.2, -7.5, 5.3, 3.5, 0.10, '#85796A'], [19, -1.6, 4.8, 2.6, 0.28, '#8D7E6B'],
  [-16, 8.4, 10, 4.5, -0.21, '#786E63'], [-12, 13.1, 9.4, 3.5, -0.13, '#8A7E6E'],
  [-4, 10.2, 6.4, 3.5, 0.06, '#7D7366'], [-3.2, 15.4, 5.5, 2.6, 0.03, '#918571'],
  [13, 7.4, 9.2, 4.3, -0.21, '#796E63'], [18.4, 11.1, 5.1, 3.1, -0.20, '#8A7D6B'],
  [11, 13.4, 4.9, 3, -0.14, '#8C7F6D'],
];
const OPEN_CITY_BLOCKS = [
  [-21, -10, 12, 6, -0.29, '#877D70'], [-11, -17, 11, 6, -0.29, '#9C8F7E'],
  [-8, -8, 9, 6, -0.18, '#756E65'], [4, -15, 9, 6, 0.10, '#9F8F7F'],
  [15, -12, 12, 7, 0.18, '#776D63'], [24, -8, 7, 5, 0.25, '#948878'],
  [-22, 0, 9, 5, -0.18, '#938777'], [-12, 2, 11, 6, -0.18, '#83786B'],
  [3, -4, 12, 7, 0.12, '#766D62'], [18, -1, 12, 7, 0.12, '#9A8C7B'],
  [27, 2, 6, 4, 0.14, '#A19685'], [-26, 9, 7, 4, -0.14, '#9D9181'],
  [-16, 12, 12, 6, -0.12, '#7D7468'], [-5, 15, 8, 6, -0.10, '#9D8C7B'],
  [4, 6, 9, 7, 0.12, '#928473'], [16, 10, 10, 7, 0.18, '#7D7266'],
  [26, 12, 6, 4, 0.19, '#9C8C7C'], [8, 17, 9, 5, 0.18, '#8F8172'],
];

function drawCityRoof(x, y, w, h, angle, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = 'rgba(60,46,31,.15)';
  ctx.fillRect(-w / 2 + 0.6, -h / 2 + 0.9, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.fillStyle = 'rgba(244,234,214,.25)';
  ctx.fillRect(-w / 2, -h / 2, w, h / 2);
  ctx.strokeStyle = '#5F564B';
  ctx.lineWidth = 0.36;
  ctx.strokeRect(-w / 2, -h / 2, w, h);
  atlasPath([[-w / 2, 0], [w / 2, 0]]);
  ctx.strokeStyle = '#524C43';
  ctx.lineWidth = 0.45;
  ctx.stroke();
  ctx.restore();
}

function drawCityIcon(place, x, y) {
  const scale = cityIconScale(place);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  if (place.cityStyle !== 'walled') {
    for (const block of OPEN_CITY_BLOCKS) drawCityRoof(...block);
    ctx.restore();
    return;
  }

  // 城郭使用固定的俯视图例，避免地图缩放时改变建筑与街巷的相对位置。
  atlasPath(CITY_WALL);
  ctx.closePath();
  ctx.fillStyle = '#E1D2B6';
  ctx.fill();
  ctx.strokeStyle = 'rgba(81,68,52,.16)';
  ctx.lineWidth = 4.3;
  ctx.stroke();
  ctx.strokeStyle = '#8A7964';
  ctx.lineWidth = 2.1;
  ctx.stroke();
  ctx.strokeStyle = '#CABA9D';
  ctx.lineWidth = 0.62;
  ctx.stroke();

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  atlasPath([[-27, 5], [-19, 3], [-11, 3], [-4, 1], [6, -1], [15, 0], [25, 3]]);
  ctx.strokeStyle = '#F1E6D1';
  ctx.lineWidth = 1.55;
  ctx.stroke();
  atlasPath([[-4, 1], [-2, 7], [4, 11], [6, 18]]);
  ctx.strokeStyle = '#ECDFC4';
  ctx.lineWidth = 1.1;
  ctx.stroke();
  atlasPath([[6, -1], [8, -5], [7, -10]]);
  ctx.lineWidth = 0.9;
  ctx.stroke();
  for (const roof of CITY_ROOFS) drawCityRoof(...roof);
  ctx.restore();
}
function atlasFlagBox(x, y) {
  return { x: x - 8 * K, y: y - 48 * K, w: 41 * K, h: 54 * K };
}
function arrivalFlagPosition(f, protectedBoxes) {
  const [anchorX, anchorY] = P(...f.at);
  const offsets = [[0, 0], [0, -32], [36, 0], [-57, 0], [32, -26], [-51, -26],
    [0, 74], [46, 66], [-62, 66], [70, -16], [-90, -16], [0, -80]];
  for (const [dx, dy] of offsets) {
    const x = anchorX + dx * K, y = anchorY + dy * K;
    const box = atlasFlagBox(x, y);
    if (box.x < 24 * K || box.x + box.w > W - 24 * K || box.y < atlasY(243) * K || box.y + box.h > H - 485 * K) continue;
    if (protectedBoxes.some((other) => box.x < other.x + other.w && box.x + box.w > other.x &&
        box.y < other.y + other.h && box.y + box.h > other.y)) continue;
    return { x, y, box };
  }
  // 保留路线端点和方向，退让旗面；密集镜头无安全位置时留给后续镜头。
  return null;
}
function drawFlag(f, t, x, y, emphasis = 1) {
  const alpha = easeOut(E(t, f.t0, f.t0 + 0.28)) * (f.t1 ? 1 - E(t, f.t1 - 0.25, f.t1) : 1);
  if (alpha <= 0.01) return;
  const color = factionColor(f.faction);
  const wave = Math.sin((t - f.t0) * 2.8 + f.at[0] * 8) * 1.1 * K;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1) * emphasis;
  ctx.fillStyle = 'rgba(52,42,24,0.18)';
  ctx.beginPath(); ctx.ellipse(x, y + 2 * K, 9 * K, 3.6 * K, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#47382B'; ctx.lineWidth = 2.7 * K; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x, y + 1 * K); ctx.lineTo(x, y - 36 * K); ctx.stroke();
  const cloth = () => {
    ctx.moveTo(x + 1.5 * K, y - 36 * K);
    ctx.lineTo(x + 30 * K, y - 33.5 * K + wave);
    ctx.lineTo(x + 25 * K, y - 23.5 * K + wave * 0.55);
    ctx.lineTo(x + 30 * K, y - 13.5 * K + wave * 0.3);
    ctx.lineTo(x + 1.5 * K, y - 11 * K);
    ctx.closePath();
  };
  ctx.fillStyle = 'rgba(255,248,224,0.94)';
  ctx.beginPath(); cloth(); ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath(); cloth(); ctx.fill();
  ctx.strokeStyle = 'rgba(50,38,28,0.85)'; ctx.lineWidth = 1.35 * K;
  ctx.beginPath(); cloth(); ctx.stroke();
  ctx.fillStyle = '#47382B';
  ctx.beginPath(); ctx.arc(x, y - 36.5 * K, 2.1 * K, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#FAEED1'; ctx.strokeStyle = color; ctx.lineWidth = 1.9 * K;
  ctx.beginPath(); ctx.arc(x, y, 4.2 * K, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.restore();
}
function drawAtlasCities(t) {
  const opening = S.regionalOpening;
  for (const p of PLACES) {
    if (p.cls !== 'city') continue;
    if (opening && t < opening.end && opening.labels.includes(p.name)) continue;
    if (CAM.zl < (p.minZoom || 0)) continue;
    const [x, y] = P(...p.at);
    if (x < 56 * K || x > W - 56 * K || y < atlasY(244) * K || y > H - 500 * K) continue;
    const half = cityIconHalf(p), height = 24 * cityIconScale(p);
    FRAME_BOXES.push({ x: x - half, y: y - height, w: half * 2, h: height * 2 });
    drawCityIcon(p, x, y);
  }
}
function makeWoodsTexture(woods, index, slopes) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 192;
  const layer = tile.getContext('2d');
  const rnd = mulberry32(1981 + index);
  const points = Array.from({ length: 7 }, () => {
    const angle = rnd() * Math.PI * 2, distance = Math.sqrt(rnd()) * 45;
    return [96 + Math.cos(angle) * distance, 96 + Math.sin(angle) * distance, 30 + rnd() * 18];
  });
  for (const [x, y, r] of points) {
    const canopy = layer.createRadialGradient(x, y, r * 0.12, x, y, r);
    canopy.addColorStop(0, 'rgba(69,87,54,0.26)');
    canopy.addColorStop(0.58, 'rgba(91,111,68,0.18)');
    canopy.addColorStop(1, 'rgba(91,111,68,0)');
    layer.fillStyle = canopy;
    layer.fillRect(x - r, y - r, r * 2, r * 2);
  }
  for (let i = 0; i < 300; i++) {
    const [x, y, r] = points[i % points.length];
    const angle = rnd() * Math.PI * 2, distance = Math.sqrt(rnd()) * r * 0.78;
    const size = 0.7 + rnd() * 2.0;
    layer.fillStyle = i % 4 ? 'rgba(55,76,43,0.22)' : 'rgba(205,207,148,0.24)';
    layer.beginPath();
    layer.arc(x + Math.cos(angle) * distance, y + Math.sin(angle) * distance, size, 0, Math.PI * 2);
    layer.fill();
  }
  if (slopes.length) {
    const size = tile.width, pixels = layer.getImageData(0, 0, size, size);
    const [centerX, centerY] = merc(...woods.at, 0);
    const radius = woods.radiusKm * 1000 * 256 / (40075017 * Math.cos(woods.at[1] * Math.PI / 180));
    for (let y = 0; y < size; y++) {
      const wy = centerY + (2 * (y + 0.5) / size - 1) * radius;
      for (let x = 0; x < size; x++) {
        const wx = centerX + (2 * (x + 0.5) / size - 1) * radius;
        const slope = slopes.find((area) => wx >= area.left && wx < area.right && wy >= area.top && wy < area.bottom);
        if (!slope) continue;
        const sx = Math.floor((wx - slope.left) * slope.width / (slope.right - slope.left));
        const sy = Math.floor((wy - slope.top) * slope.height / (slope.bottom - slope.top));
        // 坡度只调节示意林地的覆盖，未配置林地的区域不生成植被。
        const value = slope.data[(sy * slope.width + sx) * 4] / 255;
        pixels.data[(y * size + x) * 4 + 3] *= 0.12 + value * 0.88;
      }
    }
    layer.putImageData(pixels, 0, 0);
  }
  return tile;
}

function drawAtlasWoods() {
  if (!S.atlas) return;
  ctx.save();
  ctx.globalAlpha = 0.60 + 0.28 * E(CAM.zl, 9.8, 12.1);
  ctx.imageSmoothingQuality = 'high';
  for (const [index, woods] of S.atlas.woods.entries()) {
    const [x, y] = P(...woods.at);
    const lat = woods.at[1] * Math.PI / 180;
    const r = woods.radiusKm * 1000 * CAM.s / (40075017 * Math.cos(lat));
    if (r < 7 * K || x + r < 0 || x - r > W || y + r < 0 || y - r > H) continue;
    ctx.drawImage(WOOD_TEXTURES[index], x - r, y - r, r * 2, r * 2);
  }
  ctx.restore();
}

function drawAtlasTerrain() {
  if (!S.atlas) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const railway of S.atlas.railways) {
    const points = railway.path.map((at) => P(...at));
    const { tip } = pathAt(railway.path, 0.61);
    atlasPath(points);
    ctx.strokeStyle = 'rgba(255,250,227,0.86)'; ctx.lineWidth = 9 * K; ctx.stroke();
    ctx.strokeStyle = '#615351'; ctx.lineWidth = 4.2 * K; ctx.stroke();
    ctx.strokeStyle = '#F5E7CA'; ctx.lineWidth = 2.1 * K;
    ctx.setLineDash([5 * K, 5 * K]); ctx.stroke(); ctx.setLineDash([]);
    if (tip[0] > 60 * K && tip[0] < W - 180 * K && tip[1] > atlasY(245) * K && tip[1] < 1320 * K) {
      text(railway.name, tip[0] + 11 * K, tip[1] - 12 * K, { size: 23, color: '#493F3B', halo: '#EFE3C8' });
    }
  }
  ctx.restore();
}

function drawAtlasLandmarks() {
  if (!S.atlas) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const range of S.atlas.ranges) {
    const { tip: at, ang } = pathAt(range.path, 0.5);
    if (at[0] < 110 * K || at[0] > W - 110 * K || at[1] < atlasY(238) * K || at[1] > 1370 * K) continue;
    const tilt = ang > Math.PI / 2 || ang < -Math.PI / 2 ? ang + Math.PI : ang;
    ctx.save();
    ctx.translate(...at); ctx.rotate(tilt);
    const label = [...range.name].join(' ');
    const labelWidth = text(label, 0, -10 * K, { size: 31, color: '#6D6150', halo: 'rgba(236,226,201,.93)', align: 'center' });
    FRAME_BOXES.push({ x: at[0] - labelWidth / 2 - 8 * K, y: at[1] - 42 * K, w: labelWidth + 16 * K, h: 52 * K });
    ctx.restore();
  }
  for (const gate of S.atlas.gates) {
    const [x, y] = P(...gate.at);
    const points = gate.wall.map((at) => P(...at));
    const size = K * (0.72 + 1.04 * E(CAM.zl, 10, 12.7));
    atlasPath(points);
    ctx.strokeStyle = 'rgba(82,60,44,0.32)'; ctx.lineWidth = 10 * size; ctx.stroke();
    ctx.strokeStyle = '#AA8F6E'; ctx.lineWidth = 6.8 * size; ctx.stroke();
    ctx.setLineDash([5.2 * size, 4.2 * size]);
    ctx.strokeStyle = '#55483A'; ctx.lineWidth = 3.3 * size; ctx.stroke(); ctx.setLineDash([]);
    if (CAM.zl >= 11.8) {
      for (const [i, [tx, ty]] of points.entries()) {
        if (i % 3 !== 0 || Math.hypot(tx - x, ty - y) < 30 * size) continue;
        ctx.fillStyle = '#C6AA83'; ctx.strokeStyle = '#6C5846'; ctx.lineWidth = 1.2 * size;
        ctx.fillRect(tx - 4.5 * size, ty - 8 * size, 9 * size, 9 * size);
        ctx.strokeRect(tx - 4.5 * size, ty - 8 * size, 9 * size, 9 * size);
        ctx.fillStyle = '#6C5846';
        for (let tooth = -1; tooth <= 1; tooth++) ctx.fillRect(tx + (tooth * 3 - 0.9) * size, ty - 10 * size, 1.8 * size, 2 * size);
      }
    }
    if (x < -40 * K || x > W + 40 * K || y < atlasY(242) * K || y > 1380 * K) continue;
    drawGateTower(x, y, size, gate.form);
    FRAME_BOXES.push({ x: x - 42 * size, y: y - 54 * size, w: 84 * size, h: 82 * size });
  }
  ctx.restore();
}

function drawGraticule() {
  const degreesOnScreen = VB[2] - VB[0];
  const target = degreesOnScreen / 5;
  const unit = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 5, 10].find((n) => n * unit >= target) * unit;
  ctx.save();
  ctx.lineWidth = K;
  ctx.strokeStyle = 'rgba(86,76,56,0.16)';
  ctx.setLineDash([3 * K, 8 * K]);
  ctx.beginPath();
  for (let ix = Math.ceil(VB[0] / step); ix * step < VB[2]; ix++) {
    const [x] = P(ix * step, CAM.lat);
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
  }
  for (let iy = Math.ceil(VB[1] / step); iy * step < VB[3]; iy++) {
    const [, y] = P(CAM.lon, iy * step);
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
  }
  ctx.stroke();
  ctx.restore();
}
function drawRegionalLabels(t) {
  const opening = S.regionalOpening;
  if (!opening || t >= opening.end) return;
  ctx.save();
  ctx.globalAlpha = 1 - E(t, opening.end - 1.25, opening.end);
  for (const name of opening.labels) {
    const place = PLACES.find((p) => p.name === name);
    const [x, y] = P(...place.at);
    if (x < 48 * K || x > W - 48 * K || y < 370 * K || y > H - 500 * K) continue;
    const isWater = place.cls === 'river', isCity = place.cls === 'city';
    const focus = name === opening.labels[0];
    const isRight = x > W * 0.77;
    const dx = (isRight ? -1 : 1) * (isCity ? cityIconHalf(place) / K + 10 : 18);
    if (isCity) {
      ctx.save(); ctx.globalAlpha = 1; drawCityIcon(place, x, y); ctx.restore();
    } else if (!isWater) {
      ctx.beginPath();
      ctx.arc(x, y, (focus ? 8 : 4) * K, 0, Math.PI * 2);
      ctx.fillStyle = focus ? '#9D392F' : ATLAS.ink;
      ctx.fill();
    }
    text(name, isWater ? x : x + dx * K, y, {
      align: isWater ? 'center' : isRight ? 'right' : 'left',
      size: focus ? 44 : isWater ? 33 : 28,
      color: focus ? '#9D392F' : isWater ? '#204D60' : ATLAS.ink,
      halo: isWater ? '#DCEBF0' : '#F6F0E1',
      haloW: 7,
    });
  }
  ctx.restore();
}

function layoutAtlasPlaces(t) {
  const openingEnd = S.regionalOpening?.end;
  if (openingEnd && t < openingEnd - 1) return [];
  const layout = FRAME_BOXES.map((box) => [box.x, box.y, box.x + box.w, box.y + box.h]);
  const labels = [];
  const gateByName = new Map((S.atlas?.gates || []).map((gate) => [gate.name, gate]));
  const rank = { city: 0, pass: 1, tactical: 2, town: 3, ferry: 4, river: 5 };
  const cue = (S.elements || []).find((e) => e.type === 'engagement' && t >= e.t0 && t < e.t1);
  const isFocus = (p) => cue && (p.name === cue.place || (!cue.place && p.at[0] === cue.at[0] && p.at[1] === cue.at[1]));
  const priority = (p) => isFocus(p) ? -1 : (rank[p.cls] ?? 6);
  const ordered = [...PLACES].sort((a, b) => priority(a) - priority(b));
  for (const p of ordered) {
    const focus = isFocus(p);
    if (!focus && CAM.zl < (p.minZoom || 0)) continue;
    if (t < (S.regionalOpening?.end ?? 0) && S.regionalOpening.labels.includes(p.name)) continue;
    const [x, y] = P(...p.at);
    if (x < 56 * K || x > W - 56 * K || y < atlasY(244) * K || y > H - 500 * K) continue;
    const prominent = ['city', 'pass', 'tactical'].includes(p.cls);
    const size = focus ? 33 : prominent ? 29 : 22;
    const width = Math.max(...[p.name, p.note].filter(Boolean).map((value) => {
      ctx.font = '700 ' + Math.round((value === p.name ? size : 16) * K) + 'px ' + FONT;
      return ctx.measureText(value).width;
    }));
    const gate = gateByName.get(p.name);
    const iconHalf = p.cls === 'city' ? cityIconHalf(p) : gate ? 42 * K * (0.72 + 1.04 * E(CAM.zl, 10, 12.7)) : 0;
    const pad = 16 * K + (iconHalf ? iconHalf + 8 * K : 0);
    const water = p.cls === 'river';
    const preferredSide = water ? 0 : (x + pad + width + 84 * K > W ? -1 : 1);
    const sides = water ? [0] : [preferredSide, -preferredSide];
    let chosen = null;
    for (const dyPx of focus ? [0, -28, 28, -52, 52, -80, 80, -110, 110] : [0, -24, 24, -44, 44]) {
      for (const side of sides) {
        const labelY = y + dyPx * K;
        const dx = side * pad;
        const bottom = labelY + (p.note ? 40 : 19) * K;
        const box = water
          ? [x - width / 2, labelY - 19 * K, x + width / 2, bottom]
          : [side > 0 ? x + dx : x + dx - width, labelY - 19 * K, side > 0 ? x + dx + width : x + dx, bottom];
        if (box[0] < 16 * K || box[2] > W - 16 * K || box[1] < atlasY(245) * K || box[3] > H - 485 * K) continue;
        if (layout.some((placed) => !(box[2] < placed[0] || box[0] > placed[2] || box[3] < placed[1] || box[1] > placed[3]))) continue;
        chosen = { box, dx, side, labelY };
        break;
      }
      if (chosen) break;
    }
    if (!chosen) continue;
    const { box, dx, side, labelY } = chosen;
    layout.push(box);
    FRAME_BOXES.push({ x: box[0] - 6 * K, y: box[1] - 6 * K, w: box[2] - box[0] + 12 * K, h: box[3] - box[1] + 12 * K });
    labels.push({ p, x, y, dx, size, water, prominent, side, labelY });
  }
  return labels;
}
function captureAt(p, t) {
  let faction = null;
  for (const e of S.elements || []) {
    if (e.type !== 'capture' || t < e.t0) continue;
    const hit = e.place ? e.place === p.name : (Math.abs(e.at[0] - p.at[0]) < 1e-6 && Math.abs(e.at[1] - p.at[1]) < 1e-6);
    if (hit) faction = e.faction;
  }
  return faction;
}
function placeColorAt(p, t) {
  const holder = captureAt(p, t);
  return holder ? factionColor(holder) : (p.color || ATLAS.ink);
}
function drawAtlasPlaces(labels, t) {
  const openingEnd = S.regionalOpening?.end;
  for (const { p, x, y, dx, size, water, prominent, side, labelY } of labels) {
    const holder = captureAt(p, t);
    const color = holder ? factionColor(holder) : (p.color || ATLAS.ink);
    ctx.save();
    if (openingEnd) ctx.globalAlpha = E(t, openingEnd - 1, openingEnd);
    if (holder && p.cls === 'city') {
      // 易手后的城市加一圈占领方颜色的环，和地名变色一起交代归属变化
      ctx.strokeStyle = factionColor(holder);
      ctx.lineWidth = 3 * K;
      ctx.beginPath();
      ctx.arc(x, y, cityIconHalf(p) + 8 * K, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (p.cls !== 'city' && PL[p.cls]?.r !== 0) {
      ctx.fillStyle = '#FAEED1';
      ctx.strokeStyle = color;
      ctx.lineWidth = (prominent ? 2.7 : 1.7) * K;
      ctx.beginPath();
      if (p.cls === 'pass') {
        ctx.moveTo(x, y - 7 * K);
        ctx.lineTo(x + 7 * K, y);
        ctx.lineTo(x, y + 7 * K);
        ctx.lineTo(x - 7 * K, y);
        ctx.closePath();
      } else ctx.arc(x, y, (prominent ? 6 : 4) * K, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    const align = water ? 'center' : side > 0 ? 'left' : 'right';
    text(p.name, water ? x : x + dx, labelY, { size, color, align, haloW: 6 });
    if (p.note) text(p.note, water ? x : x + dx, labelY + size * 0.84 * K, { size: 16, align, color: '#62574A', haloW: 4 });
    ctx.restore();
  }
}
function drawPlaces(t) {
  const placed = [];
  const opening = S.regionalOpening;
  for (const p of PLACES) {
    if (opening && t < opening.end && opening.labels.includes(p.name)) continue;
    if (CAM.zl < (p.minZoom || 0)) continue;
    const [x, y] = P(p.at[0], p.at[1]);
    if (x < -80 || x > W + 80 || y < -40 || y > H + 40) continue;
    const st = PL[p.cls] || PL.town, isCity = p.cls === 'city';
    const fs = st.size * K * (isCity ? clamp(1 + (CAM.zl - 9) * 0.06, 0.85, 1.25) : 1);
    ctx.font = '700 ' + Math.round(fs) + 'px ' + FONT;
    const tw = ctx.measureText(p.name).width;
    const rx = x + (isCity ? cityIconHalf(p) : st.r * K) + 6 * K, ry = y - fs * 0.62;
    const box = [rx - 4, ry - 4, rx + tw + 4, ry + fs * 1.24 + 4];
    if (placed.some((b) => !(b[2] < box[0] || b[0] > box[2] || b[3] < box[1] || b[1] > box[3]))) continue;
    placed.push(box);
    if (isCity) drawCityIcon(p, x, y);
    else if (st.r) { ctx.fillStyle = STYLE.halo; ctx.beginPath(); ctx.arc(x, y, (st.r + 2.5) * K, 0, 7); ctx.fill(); ctx.fillStyle = p.color || STYLE.ink; ctx.beginPath(); ctx.arc(x, y, st.r * K, 0, 7); ctx.fill(); }
    text(p.name, rx, y, { size: fs / K, color: p.color || STYLE.ink, haloW: 6 });
    if (p.note) text(p.note, rx, y + fs * 1.1, { size: 18, weight: 500, color: 'rgba(22,24,28,0.6)', haloW: 4 });
  }
}

function pathAt(path, u) {
  const pts = path.map(([lo, la]) => P(lo, la));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[cum.length - 1] || 1, target = total * clamp(u, 0, 1);
  const out = [pts[0]];
  let tip = pts[0], dir = [1, 0];
  for (let i = 1; i < pts.length; i++) {
    dir = [pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]];
    if (cum[i] <= target) { out.push(pts[i]); tip = pts[i]; continue; }
    const seg = cum[i] - cum[i - 1] || 1, f = (target - cum[i - 1]) / seg;
    tip = [pts[i - 1][0] + dir[0] * f, pts[i - 1][1] + dir[1] * f];
    out.push(tip); break;
  }
  const n = Math.hypot(dir[0], dir[1]) || 1;
  return { pts: out, tip, ang: Math.atan2(dir[1] / n, dir[0] / n) };
}
function smoothArrowPixels(path) {
  const pts = path.map(([lo, la]) => P(lo, la));
  if (pts.length === 2) {
    const [a, b] = pts;
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
    const seed = Math.abs(Math.round(path[0][0] * 3.1 + path[0][1] * 1.7 + path[1][0] * 2.3 + path[1][1] * 0.9));
    const bend = (seed % 2 ? 1 : -1) * Math.min(len * 0.1, 72 * K);
    const mx = (a[0] + b[0]) / 2 - dy / len * bend;
    const my = (a[1] + b[1]) / 2 + dx / len * bend;
    const out = [];
    for (let i = 0; i <= 18; i++) {
      const u = i / 18, v = 1 - u;
      out.push([v * v * a[0] + 2 * v * u * mx + u * u * b[0], v * v * a[1] + 2 * v * u * my + u * u * b[1]]);
    }
    return out;
  }
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let s = 0; s < 10; s++) {
      const u = s / 10, u2 = u * u, u3 = u2 * u;
      out.push([
        0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * u + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * u2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * u3),
        0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * u + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * u2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * u3),
      ]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}
function pixelPathAt(pts, u, trailing = 0) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[cum.length - 1] || 1, target = total * clamp(u, 0, 1);
  const out = [pts[0]];
  let tip = pts[0], dir = [1, 0];
  for (let i = 1; i < pts.length; i++) {
    dir = [pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]];
    if (cum[i] <= target) { out.push(pts[i]); tip = pts[i]; continue; }
    const seg = cum[i] - cum[i - 1] || 1, f = (target - cum[i - 1]) / seg;
    tip = [pts[i - 1][0] + dir[0] * f, pts[i - 1][1] + dir[1] * f];
    out.push(tip);
    break;
  }
  const n = Math.hypot(dir[0], dir[1]) || 1;
  const geometry = { pts: out, tip, ang: Math.atan2(dir[1] / n, dir[0] / n) };
  const gap = Math.min(trailing, total * 0.45);
  if (!gap || target <= total - gap) return geometry;
  const head = pixelPathAt(pts, 1 - gap / total);
  return { ...geometry, head };
}
const ARROW_LANES = new Map();
function prepareArrowLanes() {
  const byDestination = new Map();
  const arr = (S.elements || []).filter((entry) => entry.type === 'arrow' && entry.arrowhead !== false);
  for (const arrow of arr.sort((a, b) => (a.t1 ?? a.t0) - (b.t1 ?? b.t0))) {
    const key = arrow.path.at(-1).map((n) => n.toFixed(4)).join(',');
    const group = byDestination.get(key) ?? [];
    const start = arrow.t1 ?? arrow.t0 + 2;
    const stop = arrow.t2 === undefined ? Infinity : arrow.t2 + 0.5;
    const occupied = new Set(group.filter((other) => other.stop > start && other.start < stop).map((other) => other.lane));
    let lane = 0;
    while (occupied.has(lane)) lane++;
    ARROW_LANES.set(arrow, lane);
    group.push({ start, stop, lane });
    byDestination.set(key, group);
  }
}

function arrowFrameGeometry(t) {
  const routes = new Map();
  if (openingMapOnly(t)) return routes;
  for (const arrow of S.elements || []) {
    if (arrow.type !== 'arrow' || t <= arrow.t0 || (arrow.t2 && t >= arrow.t2 + 0.5)) continue;
    const u = easeIO(E(t, arrow.t0, arrow.t1 ?? arrow.t0 + 2));
    const trailing = (ARROW_LANES.get(arrow) || 0) * 58 * K;
    routes.set(arrow, pixelPathAt(smoothArrowPixels(arrow.path), u, trailing));
  }
  return routes;
}

function drawArrow(a, t, geometry) {
  const col = factionColor(a.faction);
  const w = (a.width || 9) * K;
  const { pts, tip, ang } = geometry.head ?? geometry;
  const fade = a.t2 ? 1 - E(t, a.t2, a.t2 + 0.5) : 1;
  ctx.save(); ctx.globalAlpha = clamp(fade, 0, 1); ctx.lineJoin = 'round'; ctx.lineCap = a.style === 'dashed' ? 'butt' : 'round';
  // 共用地理终点的路线保留细引导线，沿各自来路错开箭头尖。
  if (geometry.head) {
    atlasPath(geometry.pts); ctx.strokeStyle = col; ctx.lineWidth = 2.5 * K;
    ctx.setLineDash([5 * K, 4 * K]); ctx.stroke(); ctx.setLineDash([]);
  }
  const trace = () => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); };
  if (a.style === 'dashed') ctx.setLineDash([16 * K, 12 * K]);
  trace(); ctx.strokeStyle = cinematic() ? 'rgba(255,241,210,0.94)' : 'rgba(255,255,255,0.9)';
  ctx.lineWidth = w + (cinematic() ? 8 : 5) * K; ctx.stroke();
  trace(); ctx.strokeStyle = col; ctx.lineWidth = w; ctx.stroke();
  if (cinematic() && a.style !== 'dashed' && w > 9 * K) {
    ctx.setLineDash([2 * K, 12 * K]);
    trace(); ctx.strokeStyle = '#F7E8CA'; ctx.lineWidth = 1.6 * K; ctx.stroke();
  }
  ctx.setLineDash([]);
  if (a.arrowhead === false) { ctx.restore(); return; }
  const hs = w * 2.6;
  ctx.translate(tip[0], tip[1]); ctx.rotate(ang);
  ctx.beginPath(); ctx.moveTo(hs * 0.55, 0); ctx.lineTo(-hs * 0.45, hs * 0.52); ctx.lineTo(-hs * 0.45, -hs * 0.52); ctx.closePath();
  ctx.strokeStyle = cinematic() ? 'rgba(255,241,210,0.94)' : 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 5 * K; ctx.stroke(); ctx.fillStyle = col; ctx.fill();
  ctx.restore();
}
function unitPos(u, t) {
  if (!u.move) return u.at;
  const f = easeIO(E(t, u.move.t0, u.move.t1));
  const pts = u.move.path, cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const target = cum[cum.length - 1] * f;
  for (let i = 1; i < pts.length; i++) {
    if (cum[i] >= target) { const seg = cum[i] - cum[i - 1] || 1, k = (target - cum[i - 1]) / seg; return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k]; }
  }
  return pts[pts.length - 1];
}
function atlasUnitBox(u, x, y) {
  const fs = (u.size || 28) * K;
  ctx.font = '700 ' + Math.round(fs) + 'px ' + FONT;
  const titleWidth = ctx.measureText(u.label).width + 54 * K;
  ctx.font = '700 ' + Math.round(18 * K) + 'px ' + FONT;
  const w = Math.max(titleWidth, u.sub ? ctx.measureText(u.sub).width + 30 * K : 0);
  const h = Math.max(43 * K, fs * 1.5) + (u.sub ? 26 * K : 0);
  return { x: clamp(x - w / 2, 54 * K, W - w - 54 * K), y: y - h / 2, w, h };
}
function drawUnit(u, t, protectedBoxes) {
  if (t <= u.t0 || t >= (u.t1 ?? Infinity)) return;
  const a = easeOut(E(t, u.t0, u.t0 + 0.3)) * (u.t1 ? 1 - E(t, u.t1 - 0.3, u.t1) : 1);
  const pos = unitPos(u, t), [x, y] = P(pos[0], pos[1]);
  const col = factionColor(u.faction);
  const fs = (u.size || 28) * K;
  if (cinematic()) {
    const original = atlasUnitBox(u, x, y);
    const mapBottom = H - 485 * K;
    const preferred = { ...original, y: clamp(original.y, atlasY(245) * K, mapBottom - original.h) };
    const box = annotationFree(preferred, protectedBoxes) ? preferred : atlasCardBox(x, y, original.w, original.h, protectedBoxes, 24);
    if (!box) return;
    protectedBoxes.push(box);
    ctx.save();
    ctx.globalAlpha = clamp(a, 0, 1);
    const { x: bx, y: by, w: bw, h } = box;
    const titleY = by + (h - (u.sub ? 26 * K : 0)) / 2;
    ctx.shadowColor = 'rgba(57,43,22,0.22)';
    ctx.shadowBlur = 8 * K;
    ctx.shadowOffsetY = 3 * K;
    ctx.fillStyle = '#FCF1D9';
    roundRect(ctx, bx, by, bw, h, 5 * K); ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1.8 * K;
    ctx.strokeStyle = col;
    ctx.stroke();
    ctx.fillStyle = col;
    ctx.fillRect(bx + 13 * K, titleY - 5 * K, 10 * K, 10 * K);
    text(u.label, bx + 33 * K, titleY, { size: fs / K, color: ATLAS.ink, halo: null });
    if (u.sub) text(u.sub, bx + bw / 2, by + h - 15 * K, { size: 18, align: 'center', color: ATLAS.ink, halo: null });
    ctx.restore();
    return;
  }
  ctx.save(); ctx.translate(x, y); ctx.scale(0.72 + 0.28 * a, 0.72 + 0.28 * a); ctx.globalAlpha = clamp(a, 0, 1);
  ctx.font = '700 ' + Math.round(fs) + 'px ' + FONT;
  const tw = ctx.measureText(u.label).width, bw = tw + 30 * K, bh = fs * 1.75;
  ctx.shadowColor = 'rgba(0,0,0,0.28)'; ctx.shadowBlur = 12 * K; ctx.shadowOffsetY = 3 * K;
  ctx.fillStyle = col; roundRect(ctx, -bw / 2, -bh / 2, bw, bh, 7 * K); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 3 * K; ctx.strokeStyle = '#fff'; ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(u.label, 0, K);
  if (u.sub) text(u.sub, 0, bh / 2 + 20 * K, { size: 22, align: 'center', color: STYLE.ink, haloW: 6 });
  ctx.restore();
}
// 爆炸的随机参数按种子算一次并缓存：同一颗弹每一帧用同一组数，烟柱才不会逐帧乱跳
const EXP_CACHE = new Map();
function expParams(e) {
  const key = (e.seed || 1) + '|' + (e.smoke ?? 1) + '|' + (e.kind || 'shell');
  let p = EXP_CACHE.get(key);
  if (p) return p;
  const rnd = mulberry32(e.seed || 1), n = Math.max(8, Math.round(46 * (e.smoke ?? 1)));
  const smoke = [];
  for (let i = 0; i < n; i++) smoke.push({ ang: rnd() * 6.283, d0: 8 + rnd() * 110, r0: 18 + rnd() * 40, al0: 0.2 + rnd() * 0.28, delay: rnd() * 0.4, rise: 30 + rnd() * 60, wob: (rnd() - 0.5) * 34, wf: 0.4 + rnd() * 0.6, ph: rnd() * 6.283 });
  const rs = mulberry32((e.seed || 1) * 31 + 7), sparks = [];
  for (let i = 0; i < 14; i++) sparks.push({ ang: rs() * 6.283, sp: 140 + rs() * 260, len: 10 + rs() * 16, a: 0.6 + rs() * 0.4, hue: Math.round(170 + rs() * 60) });
  p = { smoke, sparks };
  EXP_CACHE.set(key, p);
  return p;
}
// 地面焦痕：画在河流之上、地名之下，番号和地名不会被盖住
function drawGround(t) {
  for (const e of S.explosions || []) {
    const age = t - e.t, life = e.linger ?? 6;
    if (age < 0 || age > life) continue;
    const [x, y] = P(e.at[0], e.at[1]);
    const sc = (e.scale || 1) * K, r = 62 * sc;
    const a = 0.34 * (1 - E(age, life * 0.6, life));
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(40,34,28,' + a + ')'); g.addColorStop(0.55, 'rgba(40,34,28,' + a * 0.5 + ')'); g.addColorStop(1, 'rgba(40,34,28,0)');
    ctx.save(); ctx.translate(x, y); ctx.scale(1, 0.6); ctx.translate(-x, -y);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    ctx.restore();
  }
}
function drawExplosion(e, t) {
  const age = t - e.t, life = e.linger ?? 5.2;
  if (age < 0 || age > life) return;
  const [x, y] = P(e.at[0], e.at[1]);
  const sc = (e.scale || 1) * K;
  const wind = e.wind || [26, -8];
  const prm = expParams(e);
  // 1) 冲击波环
  if (age < 0.55) {
    const u = age / 0.55, rr = 150 * sc * easeOut(u);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,' + 0.85 * (1 - u) + ')'; ctx.lineWidth = (5 * (1 - u) + 1) * K;
    ctx.beginPath(); ctx.ellipse(x, y, rr, rr * 0.62, 0, 0, 7); ctx.stroke();
    ctx.strokeStyle = 'rgba(22,24,28,' + 0.35 * (1 - u) + ')'; ctx.lineWidth = 2 * K;
    ctx.beginPath(); ctx.ellipse(x, y, rr + 5 * K, (rr + 5 * K) * 0.62, 0, 0, 7); ctx.stroke();
    ctx.restore();
  }
  // 2) 火球：白芯 → 黄 → 橙 → 暗红
  const fireDur = e.kind === 'fire' ? 1.7 : 1.15;
  if (age < fireDur) {
    const u = age / fireDur, k = 1 - u, r = (58 + 92 * easeOut(u)) * sc, cy = y - age * 26 * sc;
    const g = ctx.createRadialGradient(x, cy, 0, x, cy, r);
    g.addColorStop(0, 'rgba(255,250,225,' + 0.98 * k + ')');
    g.addColorStop(0.28, 'rgba(255,206,96,' + 0.9 * k + ')');
    g.addColorStop(0.6, 'rgba(236,112,28,' + 0.72 * k + ')');
    g.addColorStop(1, 'rgba(120,30,10,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, cy, r, 0, 7); ctx.fill();
  }
  // 3) 火星
  if (age < 0.75) {
    const u = age / 0.75;
    ctx.save(); ctx.lineCap = 'round';
    for (const s of prm.sparks) {
      const d = s.sp * sc * easeOut(u) * 0.55, len = s.len * sc * (1 - u * 0.5);
      const px = x + Math.cos(s.ang) * d, py = y + Math.sin(s.ang) * d * 0.62 - age * 30 * sc;
      ctx.strokeStyle = 'rgba(255,' + s.hue + ',70,' + (1 - u) * s.a + ')'; ctx.lineWidth = 2.2 * K;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px - Math.cos(s.ang) * len, py - Math.sin(s.ang) * len * 0.62); ctx.stroke();
    }
    ctx.restore();
  }
  // 4) 烟柱：上升、扩散、随风飘，由黑转灰
  const wdx = wind[0] * sc, wdy = wind[1] * sc;
  for (let i = 0; i < prm.smoke.length; i++) {
    const s = prm.smoke[i], a2 = age - s.delay;
    if (a2 < 0) continue;
    const grow = 0.35 + Math.min(1, a2 / 1.2);
    const px = x + Math.cos(s.ang) * s.d0 * sc * grow + wdx * a2 * s.wf + s.wob * sc * Math.sin(a2 * 1.7 + s.ph);
    const py = y + Math.sin(s.ang) * s.d0 * sc * 0.55 * grow - s.rise * sc * a2 * 0.7 + wdy * a2;
    const r = s.r0 * sc * (0.6 + a2 * 0.42);
    const al = clamp(s.al0 * Math.min(1, a2 / 0.3) * (1 - E(a2, life * 0.35, life)), 0, 1);
    if (al <= 0.01) continue;
    const shade = Math.round(44 + Math.min(1, a2 / 2.0) * 66);
    const g = ctx.createRadialGradient(px, py, 0, px, py, r);
    g.addColorStop(0, 'rgba(' + shade + ',' + (shade - 2) + ',' + (shade - 6) + ',' + al + ')');
    g.addColorStop(1, 'rgba(' + shade + ',' + (shade - 2) + ',' + (shade - 6) + ',0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(px, py, r, 0, 7); ctx.fill();
  }
}
function annotationFree(box, others, pad = 8 * K) {
  return noAnnotationOverlap(box, others, pad);
}
function atlasCardBox(x, y, w, h, protectedBoxes, firstGap = 48) {
  if (w > W - 108 * K || h > H - (atlasY(245) + 485) * K) return null;
  const options = [];
  for (const gapPx of [firstGap, 96, 150, 218]) {
    const gap = gapPx * K;
    options.push([x + gap, y - h - gap]);
    options.push([x - w - gap, y - h - gap]);
    options.push([x + gap, y + gap]);
    options.push([x - w - gap, y + gap]);
    options.push([x - w / 2, y - h - gap]);
    options.push([x - w / 2, y + gap]);
    options.push([x + gap, y - h / 2]);
    options.push([x - w - gap, y - h / 2]);
  }
  for (const [left, top] of options) {
    const bx = clamp(left, 54 * K, W - w - 54 * K);
    const by = clamp(top, atlasY(245) * K, H - h - 485 * K);
    const box = { x: bx, y: by, w, h };
    if (annotationFree(box, protectedBoxes)) return box;
  }
  return null;
}
function drawCard(c, t, protectedBoxes) {
  if (t < c.t0 || t > (c.t1 ?? Infinity)) return;
  const a = easeOut(E(t, c.t0, c.t0 + 0.35)) * (c.t1 ? 1 - E(t, c.t1 - 0.3, c.t1) : 1);
  const [x, y] = P(c.at[0], c.at[1]);
  const fs = 25 * K, lh = 37 * K, pad = 18 * K;
  ctx.font = '700 ' + Math.round(fs) + 'px ' + FONT;
  const w = Math.max(ctx.measureText(c.title).width, ...c.lines.map((l) => ctx.measureText(l).width)) + pad * 2 + (cinematic() ? 9 * K : 0);
  const h = 48 * K + pad + c.lines.length * lh;
  let bx = x + 46 * K, by = y - h - 64 * K;
  bx = clamp(bx, 24 * K, W - w - 24 * K); by = clamp(by, 190 * K, H - h - 420 * K);
  ctx.save(); ctx.globalAlpha = clamp(a, 0, 1);
  if (cinematic()) {
    const accent = c.faction === 'dark' ? ATLAS.accent : factionColor(c.faction);
    const box = atlasCardBox(x, y, w, h, protectedBoxes);
    if (!box) { ctx.restore(); return; }
    bx = box.x; by = box.y;
    const attachY = by > y ? by : by + h;
    const attachX = clamp(x, bx + 14 * K, bx + w - 14 * K);
    const leader = { x: Math.min(x, attachX), y: Math.min(y, attachY), w: Math.abs(x - attachX), h: Math.abs(y - attachY) };
    if (annotationFree(leader, protectedBoxes, 3 * K)) {
      ctx.strokeStyle = '#695843'; ctx.lineWidth = 2 * K;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(attachX, attachY); ctx.stroke();
    }
    protectedBoxes.push(box);
    ctx.fillStyle = ATLAS.dark;
    roundRect(ctx, bx, by, w, h, 6 * K); ctx.fill();
    ctx.fillStyle = accent; ctx.fillRect(bx + 13 * K, by + 13 * K, 4 * K, 27 * K);
    text(c.title, bx + pad + 9 * K, by + 26 * K, { size: 25, color: ATLAS.light, halo: null });
    ctx.fillStyle = 'rgba(239,192,128,0.33)'; ctx.fillRect(bx + pad, by + 48 * K, w - 2 * pad, K);
    c.lines.forEach((line, i) => {
      text(line, bx + pad, by + 48 * K + pad / 2 + (i + 0.5) * lh, { size: 24, color: ATLAS.secondary, halo: null });
    });
    ctx.restore();
    return;
  }
  ctx.strokeStyle = 'rgba(18,22,30,0.85)'; ctx.lineWidth = 2.5 * K; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(clamp(x, bx + 12 * K, bx + w - 12 * K), by + h); ctx.stroke();
  ctx.fillStyle = STYLE.card; roundRect(ctx, bx, by, w, h, 9 * K); ctx.fill();
  ctx.fillStyle = (FAC[c.faction] || FAC.dark).color; roundRect(ctx, bx, by, w, 46 * K, 9 * K); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.font = '700 ' + Math.round(27 * K) + 'px ' + FONT; ctx.fillText(c.title, bx + pad, by + 23 * K);
  ctx.font = '700 ' + Math.round(fs) + 'px ' + FONT;
  c.lines.forEach((l, i) => ctx.fillText(l, bx + pad, by + 48 * K + pad * 0.5 + (i + 0.5) * lh));
  ctx.restore();
}
function drawPulse(p, t) {
  if (t < p.t0 || t > (p.t1 ?? Infinity)) return;
  const [x, y] = P(p.at[0], p.at[1]);
  if (cinematic()) {
    const u = (t - p.t0) % 1.8 / 1.8;
    const enter = E(t, p.t0, p.t0 + 0.28);
    const exit = p.t1 === undefined ? 1 : 1 - E(t, p.t1 - 0.28, p.t1);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(K, K);
    ctx.globalAlpha = enter * exit * (1 - u);
    ctx.strokeStyle = '#92643A';
    ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.arc(0, 0, 16 + 63 * easeOut(u), 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = enter * exit * 0.87;
    ctx.strokeStyle = '#63462F';
    ctx.beginPath();
    for (const side of [-1, 1]) {
      for (const vertical of [-1, 1]) {
        ctx.moveTo(side * 15, vertical * 26);
        ctx.lineTo(side * 26, vertical * 26);
        ctx.lineTo(side * 26, vertical * 15);
      }
    }
    ctx.stroke();
    ctx.restore();
    return;
  }
  const col = p.color || STYLE.hl;
  for (let i = 0; i < 2; i++) {
    const ph = ((t - p.t0) * 0.9 + i * 0.5) % 1;
    ctx.strokeStyle = col; ctx.globalAlpha = (1 - ph) * 0.75; ctx.lineWidth = 3.5 * K;
    ctx.beginPath(); ctx.arc(x, y, (10 + ph * 34) * K, 0, 7); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
function drawRiverGlow(g, t) {
  if (t < g.t0 || t > (g.t1 ?? Infinity)) return;
  const r = GEO.rivers.find((x) => x.name === g.name);
  if (!r) return;
  const a = E(t, g.t0, g.t0 + 0.5) * (g.t1 ? 1 - E(t, g.t1 - 0.5, g.t1) : 1);
  ctx.save(); ctx.globalAlpha = clamp(a, 0, 1) * 0.55; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.strokeStyle = g.color || '#5AB0FF'; ctx.lineWidth = (g.width || 16) * K; strokeLines(r.lines.map((L) => ({ c: L })), false);
  ctx.restore();
}
function drawMark(m, t) {
  if (t < m.t0 || t > (m.t1 ?? Infinity)) return;
  const [x, y] = P(m.at[0], m.at[1]);
  text(m.text, x + (m.dx || 0) * K, y + (m.dy ?? -34) * K, { size: m.size || 22, weight: 700, color: 'rgba(22,24,28,0.72)', haloW: 5 });
}
function shakeAt(t) {
  let sx = 0, sy = 0;
  for (const e of S.explosions || []) {
    const age = t - e.t;
    if (age < 0 || age > 0.7) continue;
    const k = (1 - age / 0.7) * (e.shake ?? 7) * K;
    const r = mulberry32((e.seed || 1) * 977 + Math.floor(t * 30));
    sx += (r() - 0.5) * 2 * k; sy += (r() - 0.5) * 2 * k;
  }
  for (const e of S.elements || []) {
    if (e.type !== 'engagement') continue;
    const u = (t - e.t0) / ((e.t1 - e.t0) || 1);
    if (!(u > 0.2 && u < 0.9)) continue;
    const power = e.fire === 'barrage' ? 2.1 : e.scale === 'grand' ? 1.8 : e.fire ? 0.9 : 0.55;
    const k = Math.sin(Math.PI * clamp((u - 0.2) / 0.7, 0, 1)) * power * K;
    const r = mulberry32(913 + Math.floor(t * 30));
    sx += (r() - 0.5) * 2 * k; sy += (r() - 0.5) * 2 * k;
  }
  return [sx, sy];
}
// ---- 步兵小人：阵营只由 faction 决定（red 圆顶钢盔 + 三角旗，blue 平顶钢盔 + 方旗），不靠默认色 ----
function soldier(x, y, s, ang, col, helmet) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.16)'; ctx.beginPath(); ctx.ellipse(0, s * 0.52, s * 0.34, s * 0.12, 0, 0, 7); ctx.fill();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#fff'; ctx.lineWidth = s * 0.2;
  ctx.beginPath(); ctx.moveTo(-s * 0.1, s * 0.18); ctx.lineTo(-s * 0.14, s * 0.5); ctx.moveTo(s * 0.1, s * 0.18); ctx.lineTo(s * 0.14, s * 0.5); ctx.stroke();
  ctx.strokeStyle = col; ctx.lineWidth = s * 0.12;
  ctx.beginPath(); ctx.moveTo(-s * 0.1, s * 0.18); ctx.lineTo(-s * 0.14, s * 0.5); ctx.moveTo(s * 0.1, s * 0.18); ctx.lineTo(s * 0.14, s * 0.5); ctx.stroke();
  ctx.fillStyle = col; ctx.strokeStyle = '#fff'; ctx.lineWidth = s * 0.1;
  roundRect(ctx, -s * 0.2, -s * 0.2, s * 0.4, s * 0.44, s * 0.1); ctx.stroke(); ctx.fill();
  ctx.beginPath(); ctx.arc(0, -s * 0.34, s * 0.14, 0, 7); ctx.stroke(); ctx.fillStyle = '#F2E4D0'; ctx.fill();
  ctx.fillStyle = col;
  if (helmet === 'flat') { roundRect(ctx, -s * 0.2, -s * 0.53, s * 0.4, s * 0.13, s * 0.04); ctx.stroke(); ctx.fill(); }
  else { ctx.beginPath(); ctx.arc(0, -s * 0.36, s * 0.19, Math.PI, 0); ctx.closePath(); ctx.stroke(); ctx.fill(); }
  const dx = Math.cos(ang), dy = Math.sin(ang);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = s * 0.13;
  ctx.beginPath(); ctx.moveTo(-dx * s * 0.1, -s * 0.02 - dy * s * 0.1); ctx.lineTo(dx * s * 0.62, -s * 0.02 + dy * s * 0.62); ctx.stroke();
  ctx.strokeStyle = '#2B2F36'; ctx.lineWidth = s * 0.07;
  ctx.beginPath(); ctx.moveTo(-dx * s * 0.1, -s * 0.02 - dy * s * 0.1); ctx.lineTo(dx * s * 0.62, -s * 0.02 + dy * s * 0.62); ctx.stroke();
  ctx.restore();
}
// 点状小兵（默认）：只留阵营色，方向交给曳光弹和枪口火光
function dotUnit(x, y, s, col) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.16)'; ctx.beginPath(); ctx.ellipse(0, s * 0.14, s * 0.3, s * 0.14, 0, 0, 7); ctx.fill();
  ctx.fillStyle = col; ctx.strokeStyle = '#fff'; ctx.lineWidth = s * 0.1;
  ctx.beginPath(); ctx.arc(0, 0, s * 0.28, 0, 7); ctx.stroke(); ctx.fill();
  ctx.restore();
}
// 小旗（默认）：一根旗杆加一面阵营旗，红方三角、蓝方方旗
function flagUnit(x, y, s, col, shape) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.16)'; ctx.beginPath(); ctx.ellipse(0, s * 0.16, s * 0.26, s * 0.1, 0, 0, 7); ctx.fill();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#fff'; ctx.lineWidth = s * 0.16; ctx.beginPath(); ctx.moveTo(0, s * 0.14); ctx.lineTo(0, -s * 0.78); ctx.stroke();
  ctx.strokeStyle = STYLE.ink; ctx.lineWidth = s * 0.07; ctx.beginPath(); ctx.moveTo(0, s * 0.14); ctx.lineTo(0, -s * 0.78); ctx.stroke();
  ctx.fillStyle = col; ctx.strokeStyle = '#fff'; ctx.lineWidth = s * 0.08; ctx.lineJoin = 'round';
  if (shape === 'square') { ctx.beginPath(); ctx.rect(0, -s * 0.78, s * 0.56, s * 0.4); ctx.stroke(); ctx.fill(); }
  else { ctx.beginPath(); ctx.moveTo(0, -s * 0.78); ctx.lineTo(s * 0.62, -s * 0.58); ctx.lineTo(0, -s * 0.38); ctx.closePath(); ctx.stroke(); ctx.fill(); }
  ctx.restore();
}
function drawSquad(q, t) {
  if (t < q.t0 || t > (q.t1 ?? Infinity)) return;
  const a = easeOut(E(t, q.t0, q.t0 + 0.4)) * (q.t1 ? 1 - E(t, q.t1 - 0.3, q.t1) : 1);
  const pos = unitPos(q, t), [x, y] = P(pos[0], pos[1]);
  const col = (FAC[q.faction] || FAC.dark).color;
  const s = 44 * K * (q.scale || 1);
  let ang, dist = 0, tx = 0, ty = 0;
  if (q.target) { [tx, ty] = P(q.target[0], q.target[1]); ang = Math.atan2(ty - y, tx - x); dist = Math.hypot(tx - x, ty - y); }
  else ang = ((q.facing ?? 90) - 90) * Math.PI / 180;
  const style = q.style || 'flag';
  const n = Math.max(1, q.count || (style === 'flag' ? 3 : 6)), form = q.formation || 'line', gap = s * (q.spacing || (style === 'flag' ? 1.6 : 1.15));
  const px = -Math.sin(ang), py = Math.cos(ang), fx = Math.cos(ang), fy = Math.sin(ang);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const k = i - (n - 1) / 2;
    let ox = px * k * gap, oy = py * k * gap;
    if (form === 'wedge') { ox += fx * Math.abs(k) * gap * 0.55; oy += fy * Math.abs(k) * gap * 0.55; }
    else if (form === 'column') { const r = Math.floor(i / 2), c = i % 2; ox = px * (c - 0.5) * gap - fx * r * gap * 0.9; oy = py * (c - 0.5) * gap - fy * r * gap * 0.9; }
    pts.push([x + ox, y + oy]);
  }
  ctx.save(); ctx.globalAlpha = clamp(a, 0, 1);
  const helmet = q.faction === 'blue' ? 'flat' : 'round';
  for (const [sx, sy] of pts) { if (style === 'figure') soldier(sx, sy, s, ang, col, helmet); else if (style === 'dot') dotUnit(sx, sy, s, col); else flagUnit(sx, sy, s, col, q.faction === 'blue' ? 'square' : 'tri'); }
  if (q.fire) {
    const period = q.interval || 0.5;
    ctx.lineCap = 'round';
    for (let i = 0; i < pts.length; i++) {
      const ph = ((t - q.t0) / period + i * 0.37) % 1;
      const [sx, sy] = pts[i];
      const r0 = style === 'flag' ? 0.3 : 0.62;
      const mx = sx + fx * s * r0, my = sy - (style === 'flag' ? s * 0.1 : s * 0.02) + fy * s * r0;
      if (ph < 0.18) {
        const k = 1 - ph / 0.18;
        ctx.fillStyle = 'rgba(255,220,120,' + 0.95 * k + ')'; ctx.beginPath(); ctx.arc(mx, my, s * 0.24 * (0.6 + k * 0.6), 0, 7); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,' + 0.9 * k + ')'; ctx.beginPath(); ctx.arc(mx, my, s * 0.1, 0, 7); ctx.fill();
      }
      const reach = dist > 0 ? dist : 300 * K;
      const head = ph * reach, tail = Math.max(0, head - s * 1.7);
      ctx.strokeStyle = 'rgba(255,236,170,0.85)'; ctx.lineWidth = 2.2 * K;
      ctx.beginPath(); ctx.moveTo(mx + fx * tail, my + fy * tail); ctx.lineTo(mx + fx * head, my + fy * head); ctx.stroke();
      if (dist > 0 && ph > 0.86) {
        const k = (ph - 0.86) / 0.14;
        ctx.fillStyle = 'rgba(60,54,46,' + 0.4 * (1 - k) + ')'; ctx.beginPath(); ctx.arc(tx + (i % 3 - 1) * 14 * K, ty + (i % 2) * 10 * K, (6 + k * 12) * K, 0, 7); ctx.fill();
      }
    }
  }
  // 队旗：形状也区分阵营，色觉差异的观众也能分清（小旗样式自带旗，不再重复画）
  if (style !== 'flag') {
  const fy0 = y - s * 1.25;
  ctx.strokeStyle = STYLE.ink; ctx.lineWidth = 3 * K; ctx.beginPath(); ctx.moveTo(x, fy0 + s * 0.3); ctx.lineTo(x, fy0 - s * 0.7); ctx.stroke();
  ctx.fillStyle = col; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * K;
  if (q.faction === 'blue') { ctx.beginPath(); ctx.rect(x, fy0 - s * 0.7, s * 0.62, s * 0.42); ctx.stroke(); ctx.fill(); }
  else { ctx.beginPath(); ctx.moveTo(x, fy0 - s * 0.7); ctx.lineTo(x + s * 0.68, fy0 - s * 0.48); ctx.lineTo(x, fy0 - s * 0.26); ctx.closePath(); ctx.stroke(); ctx.fill(); }
  if (q.label) text(q.label, x, fy0 - s * 0.95, { size: 22, weight: 700, align: 'center', haloW: 5 });
  } else if (q.label) text(q.label, x, y - s * 1.1, { size: 22, weight: 700, align: 'center', haloW: 5 });
  ctx.restore();
}
// ---- 浮桥 / 栈桥：从 from 向 to 逐段铺开 ----
function drawBridge(b, t) {
  if (t < b.t0 || t > (b.t1 ?? Infinity)) return;
  const a = easeOut(E(t, b.t0, b.t0 + 0.4)) * (b.t1 ? 1 - E(t, b.t1 - 0.3, b.t1) : 1);
  const u = easeIO(E(t, b.t0, b.t0 + (b.build ?? 3)));
  const [x0, y0] = P(b.from[0], b.from[1]), [x1, y1] = P(b.to[0], b.to[1]);
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len < 1) return;
  const dx = (x1 - x0) / len, dy = (y1 - y0) / len, nx = -dy, ny = dx;
  const w = (b.width || 22) * K, cur = len * u;
  ctx.save(); ctx.globalAlpha = clamp(a, 0, 1); ctx.lineCap = 'butt';
  const seg = () => { ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + dx * cur, y0 + dy * cur); ctx.stroke(); };
  ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineWidth = w + 6 * K; seg();
  ctx.strokeStyle = b.style === 'timber' ? '#B89468' : '#B48A5A'; ctx.lineWidth = w; seg();
  ctx.strokeStyle = 'rgba(40,32,24,0.85)'; ctx.lineWidth = 2.2 * K;
  for (const sgn of [-1, 1]) { ctx.beginPath(); ctx.moveTo(x0 + nx * w / 2 * sgn, y0 + ny * w / 2 * sgn); ctx.lineTo(x0 + dx * cur + nx * w / 2 * sgn, y0 + dy * cur + ny * w / 2 * sgn); ctx.stroke(); }
  ctx.strokeStyle = 'rgba(20,20,20,0.35)'; ctx.lineWidth = 1.6 * K;
  for (let d = 6 * K; d < cur; d += 11 * K) { const qx = x0 + dx * d, qy = y0 + dy * d; ctx.beginPath(); ctx.moveTo(qx - nx * w / 2, qy - ny * w / 2); ctx.lineTo(qx + nx * w / 2, qy + ny * w / 2); ctx.stroke(); }
  if (b.style !== 'timber') {
    for (let d = w * 1.2; d < cur; d += w * 2.6) {
      ctx.save(); ctx.translate(x0 + dx * d, y0 + dy * d); ctx.rotate(Math.atan2(dy, dx) + Math.PI / 2);
      ctx.fillStyle = '#4A5058'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.4 * K;
      ctx.beginPath(); ctx.ellipse(0, 0, w * 0.34, w * 0.95, 0, 0, 7); ctx.stroke(); ctx.fill();
      ctx.restore();
    }
  }
  if (u < 1) { ctx.fillStyle = 'rgba(255,210,110,0.95)'; ctx.beginPath(); ctx.arc(x0 + dx * cur, y0 + dy * cur, 7 * K, 0, 7); ctx.fill(); }
  if (b.label) text(b.label, x0 + dx * len * 0.5 + nx * (w + 16 * K), y0 + dy * len * 0.5 + ny * (w + 16 * K), { size: 22, weight: 700, color: 'rgba(22,24,28,0.82)', haloW: 5 });
  ctx.restore();
}
// ---- 城墙：城垛 + 城门 + 旗，stateAt 之后换旗并留焦痕 ----
function drawWall(wl, t) {
  if (t < wl.t0 || t > (wl.t1 ?? Infinity)) return;
  const a = easeOut(E(t, wl.t0, wl.t0 + 0.4)) * (wl.t1 ? 1 - E(t, wl.t1 - 0.3, wl.t1) : 1);
  const [x, y] = P(wl.at[0], wl.at[1]);
  const s = 84 * K * (wl.size || 1), ww = s * 1.5, wh = s * 0.78;
  const fallen = wl.fallenTo && wl.stateAt !== undefined && t >= wl.stateAt;
  const col = (FAC[fallen ? wl.fallenTo : wl.owner] || FAC.dark).color;
  ctx.save(); ctx.globalAlpha = clamp(a, 0, 1); ctx.translate(x, y);
  ctx.fillStyle = '#EDE7DA'; ctx.strokeStyle = STYLE.ink; ctx.lineWidth = 3 * K; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.rect(-ww / 2, -wh / 2, ww, wh); ctx.fill(); ctx.stroke();
  const n = 5, cw = ww / (n * 2 - 1);
  for (let i = 0; i < n; i++) { ctx.beginPath(); ctx.rect(-ww / 2 + i * 2 * cw, -wh / 2 - cw * 0.7, cw, cw * 0.7); ctx.fill(); ctx.stroke(); }
  ctx.fillStyle = STYLE.ink; ctx.beginPath(); ctx.moveTo(-s * 0.2, wh / 2); ctx.lineTo(-s * 0.2, wh * 0.05); ctx.arc(0, wh * 0.05, s * 0.2, Math.PI, 0); ctx.lineTo(s * 0.2, wh / 2); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(22,24,28,0.28)'; ctx.lineWidth = 1.5 * K;
  for (let r = 1; r < 3; r++) { const yy = -wh / 2 + (wh / 3) * r; ctx.beginPath(); ctx.moveTo(-ww / 2 + 4 * K, yy); ctx.lineTo(ww / 2 - 4 * K, yy); ctx.stroke(); }
  if (fallen) { const k = E(t, wl.stateAt, wl.stateAt + 0.5); ctx.fillStyle = 'rgba(40,34,28,' + 0.3 * k + ')'; ctx.beginPath(); ctx.ellipse(0, 0, ww * 0.62, wh * 0.72, 0, 0, 7); ctx.fill(); }
  const fy = -wh / 2 - cw * 0.7;
  ctx.strokeStyle = STYLE.ink; ctx.lineWidth = 3 * K; ctx.beginPath(); ctx.moveTo(0, fy); ctx.lineTo(0, fy - s * 0.62); ctx.stroke();
  ctx.fillStyle = col; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * K;
  ctx.beginPath(); ctx.moveTo(0, fy - s * 0.62); ctx.lineTo(s * 0.44, fy - s * 0.48); ctx.lineTo(0, fy - s * 0.34); ctx.closePath(); ctx.stroke(); ctx.fill();
  if (wl.label) text(wl.label, 0, wh / 2 + s * 0.42, { size: 24, weight: 700, align: 'center', haloW: 5 });
  ctx.restore();
}
// ---- 战壕 / 阵地线：锯齿线，可带火力点 ----
function drawTrench(tr, t) {
  if (t < tr.t0 || t > (tr.t1 ?? Infinity)) return;
  const a = easeOut(E(t, tr.t0, tr.t0 + 0.5)) * (tr.t1 ? 1 - E(t, tr.t1 - 0.3, tr.t1) : 1);
  const col = (FAC[tr.faction] || FAC.dark).color;
  const pts = tr.path.map(([lo, la]) => P(lo, la));
  const zz = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
    const len = Math.hypot(x1 - x0, y1 - y0) || 1, n = Math.max(2, Math.round(len / (20 * K)));
    const nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
    for (let k = 0; k < n; k++) { const u = k / n, o = (k % 2 ? 9 : -9) * K; zz.push([x0 + (x1 - x0) * u + nx * o, y0 + (y1 - y0) * u + ny * o]); }
  }
  zz.push(pts[pts.length - 1]);
  ctx.save(); ctx.globalAlpha = clamp(a, 0, 1); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const stroke = (c, w) => { ctx.strokeStyle = c; ctx.lineWidth = w; ctx.beginPath(); zz.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke(); };
  stroke('rgba(255,255,255,0.92)', 11 * K); stroke(col, 6 * K);
  if (tr.fire && zz.length > 3) {
    const period = tr.interval || 0.8;
    for (let i = 0; i < Math.min(4, zz.length); i++) {
      const ph = ((t - tr.t0) / period + i * 0.29) % 1;
      if (ph > 0.2) continue;
      const p = zz[Math.floor((i + 0.5) * zz.length / Math.min(4, zz.length))], k = 1 - ph / 0.2;
      ctx.fillStyle = 'rgba(255,220,120,' + 0.95 * k + ')'; ctx.beginPath(); ctx.arc(p[0], p[1], 9 * K * (0.6 + k * 0.6), 0, 7); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,' + 0.9 * k + ')'; ctx.beginPath(); ctx.arc(p[0], p[1], 4 * K, 0, 7); ctx.fill();
    }
  }
  if (tr.label) text(tr.label, zz[0][0], zz[0][1] - 22 * K, { size: 22, weight: 700, align: 'center', haloW: 5 });
  ctx.restore();
}
// ---- 炮位：炮口火光 + 后坐 + 抛物线弹道 + 落点尘柱 ----
function drawArtillery(g, t) {
  if (t < g.t0 || t > (g.t1 ?? Infinity)) return;
  const a = easeOut(E(t, g.t0, g.t0 + 0.4)) * (g.t1 ? 1 - E(t, g.t1 - 0.3, g.t1) : 1);
  const [x, y] = P(g.at[0], g.at[1]);
  const col = (FAC[g.faction] || FAC.dark).color;
  let ang = ((g.facing ?? 45) - 90) * Math.PI / 180, dist = 0, tx = 0, ty = 0;
  if (g.target) { [tx, ty] = P(g.target[0], g.target[1]); ang = Math.atan2(ty - y, tx - x); dist = Math.hypot(tx - x, ty - y); }
  const s = 46 * K * (g.scale || 1), period = g.interval || 1.6;
  const ph = g.fire ? ((t - g.t0) / period) % 1 : 1;
  const recoil = ph < 0.12 ? (1 - ph / 0.12) * s * 0.35 : 0;
  const arc = Math.min(120 * K, dist * 0.28);
  if (g.fire && dist > 0 && ph >= 0.12 && ph <= 0.92) {
    const u = E(ph, 0.12, 0.92);
    ctx.save(); ctx.globalAlpha = clamp(a, 0, 1);
    ctx.strokeStyle = 'rgba(40,40,40,0.55)'; ctx.lineWidth = 2 * K; ctx.setLineDash([6 * K, 6 * K]);
    ctx.beginPath();
    for (let k = 0; k <= 14; k++) { const v = k / 14 * u, qx = x + Math.cos(ang) * dist * v, qy = y + Math.sin(ang) * dist * v - Math.sin(v * Math.PI) * arc; if (k) ctx.lineTo(qx, qy); else ctx.moveTo(qx, qy); }
    ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#2B2F36'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * K;
    ctx.beginPath(); ctx.arc(x + Math.cos(ang) * dist * u, y + Math.sin(ang) * dist * u - Math.sin(u * Math.PI) * arc, 5 * K, 0, 7); ctx.stroke(); ctx.fill();
    ctx.restore();
  }
  if (g.fire && dist > 0 && ph > 0.92) {
    const k = E(ph, 0.92, 1);
    ctx.save(); ctx.globalAlpha = clamp(a, 0, 1);
    for (let i = 0; i < 5; i++) { const o = (i - 2) * 9 * K; ctx.fillStyle = 'rgba(60,54,46,' + 0.42 * (1 - k) + ')'; ctx.beginPath(); ctx.arc(tx + o, ty - k * 34 * K - Math.abs(o) * 0.3, (10 + k * 16) * K, 0, 7); ctx.fill(); }
    ctx.restore();
  }
  ctx.save(); ctx.globalAlpha = clamp(a, 0, 1); ctx.translate(x, y); ctx.rotate(ang); ctx.lineCap = 'round';
  ctx.strokeStyle = '#fff'; ctx.lineWidth = s * 0.3; ctx.beginPath(); ctx.moveTo(-s * 0.1 - recoil, 0); ctx.lineTo(s * 0.95 - recoil, 0); ctx.stroke();
  ctx.strokeStyle = '#2B2F36'; ctx.lineWidth = s * 0.18; ctx.beginPath(); ctx.moveTo(-s * 0.1 - recoil, 0); ctx.lineTo(s * 0.95 - recoil, 0); ctx.stroke();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = s * 0.22; ctx.beginPath(); ctx.moveTo(-s * 0.55, s * 0.3); ctx.lineTo(0, 0); ctx.stroke();
  ctx.strokeStyle = col; ctx.lineWidth = s * 0.13; ctx.beginPath(); ctx.moveTo(-s * 0.55, s * 0.3); ctx.lineTo(0, 0); ctx.stroke();
  ctx.fillStyle = col; ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * K;
  ctx.beginPath(); ctx.arc(-s * 0.05, 0, s * 0.36, 0, 7); ctx.stroke(); ctx.fill();
  ctx.fillStyle = '#EDE7DA'; ctx.beginPath(); ctx.arc(-s * 0.05, 0, s * 0.12, 0, 7); ctx.fill();
  if (ph < 0.12) {
    const k = 1 - ph / 0.12;
    ctx.fillStyle = 'rgba(255,214,110,' + 0.95 * k + ')'; ctx.beginPath(); ctx.arc(s * 1.05, 0, s * 0.5 * (0.5 + k), 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,' + 0.9 * k + ')'; ctx.beginPath(); ctx.arc(s * 1.05, 0, s * 0.22, 0, 7); ctx.fill();
  }
  ctx.restore();
}
// ---- 持续烟柱：城头 / 阵地起火，循环上升 ----
function drawSmoke(sm, t) {
  if (t < sm.t0 || t > (sm.t1 ?? Infinity)) return;
  const a = E(t, sm.t0, sm.t0 + 0.8) * (sm.t1 ? 1 - E(t, sm.t1 - 0.8, sm.t1) : 1);
  const [x, y] = P(sm.at[0], sm.at[1]);
  const sc = (sm.scale || 1) * K, wind = sm.wind || [30, -10], n = 28, life = 4.5;
  ctx.save(); ctx.globalAlpha = clamp(a, 0, 1);
  for (let i = 0; i < n; i++) {
    const ph = ((t - sm.t0) / life + i / n) % 1, age = ph * life;
    const px = x + wind[0] * sc * age * (0.5 + (i % 5) * 0.12) + Math.sin(age * 1.3 + i * 2.1) * 14 * sc;
    const py = y - age * (34 + (i % 4) * 9) * sc;
    const r = (18 + age * 19) * sc, al = 0.62 * Math.min(1, age / 0.5) * (1 - ph), shade = Math.round(40 + ph * 66);
    const g = ctx.createRadialGradient(px, py, 0, px, py, r);
    g.addColorStop(0, 'rgba(' + shade + ',' + shade + ',' + (shade - 4) + ',' + al + ')');
    g.addColorStop(1, 'rgba(' + shade + ',' + shade + ',' + (shade - 4) + ',0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(px, py, r, 0, 7); ctx.fill();
  }
  const fl = 0.7 + 0.3 * Math.sin(t * 9 + (sm.seed || 1));
  const g2 = ctx.createRadialGradient(x, y, 0, x, y, 26 * sc);
  g2.addColorStop(0, 'rgba(255,220,130,' + 0.85 * fl + ')'); g2.addColorStop(0.5, 'rgba(240,120,30,' + 0.6 * fl + ')'); g2.addColorStop(1, 'rgba(240,120,30,0)');
  ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(x, y, 26 * sc, 0, 7); ctx.fill();
  ctx.restore();
}
function drawAtlasImpactBurst(x, y, age, power, seed) {
  if (age < 0 || age > 3.05) return;
  const rnd = mulberry32(seed);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(power * K, power * K);
  // 焦痕与环形扬尘在地面，火光和烟柱沿画面竖直方向升起。
  ctx.fillStyle = 'rgba(78,58,36,' + (0.25 * (1 - E(age, 1.85, 3.05))) + ')';
  ctx.beginPath(); ctx.ellipse(0, 4, 30 + 16 * E(age, 0, 1), 10, 0, 0, 2 * Math.PI); ctx.fill();
  if (age < 0.55) {
    const u = age / 0.55, r = 13 + 100 * easeOut(u);
    ctx.strokeStyle = 'rgba(153,88,43,' + (0.83 * (1 - u)) + ')';
    ctx.lineWidth = 3.6 * (1 - u) + 0.7;
    ctx.beginPath(); ctx.ellipse(0, 0, r, r * 0.31, 0, 0, Math.PI * 2); ctx.stroke();
  }
  for (let i = 0; i < 15; i++) {
    const drift = (rnd() - 0.38) * 61;
    const spread = rnd() * 18 + 6;
    const delay = rnd() * 0.32;
    const rise = 24 + rnd() * 73;
    const a = age - delay;
    if (a <= 0) continue;
    const opacity = E(a, 0, 0.34) * (1 - E(a, 1.38, 2.8));
    const cx = drift * Math.sqrt(a), cy = -rise * Math.pow(a, 0.79);
    const radius = spread + a * 16;
    const cloud = ctx.createRadialGradient(cx - radius * 0.18, cy - radius * 0.12, 0, cx, cy, radius);
    cloud.addColorStop(0, 'rgba(67,49,39,' + 0.64 * opacity + ')');
    cloud.addColorStop(0.55, 'rgba(112,92,70,' + 0.48 * opacity + ')');
    cloud.addColorStop(1, 'rgba(130,109,81,0)');
    ctx.fillStyle = cloud;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  }
  if (age < 0.66) {
    const u = age / 0.66, r = 18 + 36 * easeOut(u), lift = -17 - u * 34;
    const fire = ctx.createRadialGradient(0, lift + 4, 0, 0, lift, r);
    fire.addColorStop(0, 'rgba(255,245,166,' + (1 - u) + ')');
    fire.addColorStop(0.29, 'rgba(255,196,66,' + (1 - u) + ')');
    fire.addColorStop(0.58, 'rgba(229,93,28,' + (0.95 * (1 - u)) + ')');
    fire.addColorStop(1, 'rgba(161,61,21,0)');
    ctx.fillStyle = fire; ctx.fillRect(-r, lift - r, r * 2, r * 2);
  }
  const sparks = mulberry32(seed + 83);
  if (age < 0.8) {
    ctx.lineCap = 'round';
    for (let i = 0; i < 13; i++) {
      const vx = (sparks() - 0.5) * 185, vy = -40 - sparks() * 190, a = age + 0.04;
      const px = vx * a, py = vy * a + 118 * a * a;
      ctx.strokeStyle = 'rgba(218,99,30,' + (0.95 * (1 - E(age, 0.18, 0.8))) + ')';
      ctx.lineWidth = i % 4 ? 1.8 : 3.2;
      ctx.beginPath(); ctx.moveTo(px, py);
      ctx.lineTo(px - vx * 0.043, py - (vy + 236 * a) * 0.043); ctx.stroke();
    }
  }
  ctx.restore();
}

function drawAtlasSalvo(e, x, y, angle, t) {
  const seconds = t - e.t0;
  const length = e.t1 - e.t0;
  const direction = e.faction === 'red' ? -1 : 1;
  const heavy = e.fire === 'artillery' || e.fire === 'barrage';
  const barrage = e.fire === 'barrage';
  const pos = (a, b) => [
    x + (Math.cos(angle) * a - Math.sin(angle) * b) * K,
    y + (Math.sin(angle) * a + Math.cos(angle) * b) * K,
  ];
  let shots = [[0.29, -68, 29], [0.40, -33, -21], [0.52, 24, 20], [0.61, 79, -24]];
  if (barrage) {
    const rnd = mulberry32(1777);
    const count = e.scale === 'grand' ? 10 : e.scale === 'skirmish' ? 5 : 7;
    shots = Array.from({ length: count }, (_, i) => [
      Math.min(0.95, 0.2 + i * (0.72 / Math.max(1, count - 1)) + (rnd() - 0.5) * 0.015),
      (rnd() - 0.5) * 320,
      (rnd() - 0.5) * 150,
    ]);
  } else if (e.scale === 'grand') {
    shots = shots.concat([[0.34, -120, 60], [0.46, 120, -55], [0.66, -20, 90], [0.72, 42, -80]]);
  }
  if (e.units?.length) shots = shots.map(([phase, dx, dy]) => [0.38 + phase * 0.55, dx, dy]);
  if (heavy) {
    const [cx, cy] = pos(195 * direction, 43);
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(angle + (direction === 1 ? Math.PI : 0)); ctx.scale(1.22 * K, 1.22 * K);
    const opacity = E(seconds, 0.38, 0.85) * (1 - E(seconds, length - 0.52, length));
    ctx.globalAlpha = opacity;
    const firing = shots.reduce((a, [time]) => Math.min(a, seconds >= length * time - 0.14 ? seconds - (length * time - 0.14) : Infinity), Infinity);
    const recoil = firing < 0.23 ? 7 * (1 - E(firing, 0, 0.23)) : 0;
    ctx.strokeStyle = '#F1E6C9'; ctx.lineWidth = 4;
    ctx.fillStyle = factionColor(e.faction);
    ctx.beginPath(); ctx.roundRect(-29 - recoil, -8, 64, 12, 2); ctx.stroke(); ctx.fill();
    ctx.fillStyle = '#51433A'; ctx.fillRect(-33, 0, 38, 8);
    ctx.beginPath(); ctx.arc(-10, 7, 12, 0, Math.PI * 2); ctx.stroke(); ctx.fill();
    ctx.strokeStyle = '#BC9D73'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-18, 7); ctx.lineTo(-2, 7); ctx.moveTo(-10, -1); ctx.lineTo(-10, 15); ctx.stroke();
    if (firing < 0.17) {
      const r = 26 + 13 * E(firing, 0, 0.17);
      const flash = ctx.createRadialGradient(37, -4, 0, 37, -4, r);
      flash.addColorStop(0, '#FFF1A0');
      flash.addColorStop(0.35, '#F5AB35');
      flash.addColorStop(1, 'rgba(219,65,12,0)');
      ctx.globalAlpha *= 1 - firing / 0.17;
      ctx.fillStyle = flash; ctx.fillRect(37 - r, -4 - r, r * 2, r * 2);
    }
    ctx.restore();
  }
  for (const [i, [fraction, dx, dy]] of shots.entries()) {
    const [px, py] = pos(dx, dy);
    const power = (barrage ? 1.2 : heavy ? 1.04 : 0.62) * (e.scale === 'grand' ? 1.12 : 1) * (i % 2 ? 1 : 0.84);
    drawAtlasImpactBurst(px, py, seconds - length * fraction, power, 9409 + i * 121);
  }
}

function battleMarker(faction, x, y, facing, options = {}) {
  const color = factionColor(faction);
  const { vehicle = false, arrival = 1, trail = false, size = 1 } = options;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(facing * size, size);
  ctx.fillStyle = 'rgba(46,36,23,0.18)';
  ctx.beginPath();
  ctx.ellipse(2, 6, vehicle ? 15 : 13, 8, 0, 0, Math.PI * 2);
  ctx.fill();
  if (trail && arrival < 0.98) {
    ctx.strokeStyle = color;
    ctx.setLineDash([2, 5]);
    ctx.beginPath(); ctx.moveTo(-42 + 16 * arrival, 0); ctx.lineTo(-15, 0); ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.fillStyle = color;
  ctx.strokeStyle = '#FCFBF7';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(-14, -8, 28, 16, vehicle ? 3 : 1);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#FCFBF7';
  if (vehicle) {
    ctx.fillRect(4, -3, 2, 6);
    ctx.fillStyle = '#303946';
    for (const wheel of [-9, 7]) for (const edge of [-10, 7]) ctx.fillRect(wheel, edge, 5, 3);
  }
  ctx.restore();
}

function drawBattleFlag(flag, x, y, w, h) {
  if (flag !== 'red-army-1934') {
    const image = BATTLE_FLAGS.get(flag);
    if (!image) return;
    const fit = Math.min(w / image.naturalWidth, h / image.naturalHeight);
    const width = image.naturalWidth * fit, height = image.naturalHeight * fit;
    const left = x + (w - width) / 2, top = y + (h - height) / 2;
    ctx.fillStyle = '#FAF1DB';
    ctx.fillRect(left, top, width, height);
    ctx.drawImage(image, left, top, width, height);
    ctx.strokeStyle = '#F7EACF'; ctx.lineWidth = 1.4 * K;
    ctx.strokeRect(left, top, width, height);
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / 60, h / 40);
  ctx.fillStyle = '#C42630';
  ctx.fillRect(0, 0, 60, 40);
  ctx.fillStyle = '#FAD151';
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 2.1 : 5;
    const px = 50 + Math.cos(angle) * r, py = 9 + Math.sin(angle) * r;
    if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
  }
  ctx.closePath(); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(32, 10); ctx.bezierCurveTo(48, 17, 39, 36, 26, 29);
  ctx.bezierCurveTo(23, 28, 21, 25, 20, 22);
  ctx.bezierCurveTo(26, 30, 43, 26, 32, 10);
  ctx.fill();
  ctx.translate(28, 21); ctx.rotate(-Math.PI / 4);
  ctx.fillRect(-1.55, -5, 3.1, 21);
  ctx.fillRect(-6, -8, 12, 4.2);
  ctx.restore();
}

function battleInfantry(x, y, color) {
  ctx.fillStyle = color;
  ctx.strokeStyle = '#FCF4E3';
  ctx.lineWidth = 2 * K;
  ctx.beginPath(); ctx.arc(x, y - 5 * K, 4 * K, 0, Math.PI * 2); ctx.stroke(); ctx.fill();
  ctx.beginPath(); ctx.roundRect(x - 6 * K, y - K, 12 * K, 8 * K, [4 * K, 4 * K, 1, 1]);
  ctx.stroke(); ctx.fill();
}

function battleCardSize(unit) {
  if (BATTLE_CARD_SIZES.has(unit)) return BATTLE_CARD_SIZES.get(unit);
  ctx.font = '700 ' + Math.round(28 * K) + 'px ' + FONT;
  const size = { w: ctx.measureText(unit.label).width + (unit.flag ? 114 : 24) * K, h: (unit.flag ? 60 : 46) * K };
  BATTLE_CARD_SIZES.set(unit, size);
  return size;
}

function battleBounds() {
  return { left: 54 * K, right: W - 54 * K, top: atlasY(245) * K, bottom: H - 485 * K };
}

function drawBattleUnits(e, t, protectedBoxes) {
  if (!e.units?.length || t < e.t0 || t >= e.t1) return;
  const u = E(t, e.t0, e.t1);
  const near = u >= 0.31;
  const [contactX, contactY] = P(...e.at);
  if (battlePlanning) {
    if (battlePlanning.engagement === e) battlePlanning.frames.push({ phase: u, contactX,
      anchors: e.units.map((unit) => P(...unit.at)), obstacles: [...protectedBoxes] });
    return;
  }
  const stage = BATTLE_PLANS.get(e)?.findLast((phase) => phase.from <= u);
  if (!stage) return;
  const fronts = new Map();
  ctx.save();
  const opacity = easeOut(E(u, stage.from, stage.from + 0.10)) * (1 - E(u, 0.87, 1));
  for (const [index, unit] of e.units.entries()) {
    const offset = stage.slots.get(index);
    if (!offset) continue;
    const [x, y] = P(...unit.at);
    const color = factionColor(unit.faction);
    const outward = x < contactX ? -1 : 1;
    const distance = Math.hypot(x - contactX, y - contactY);
    const reserved = battleBox([x, y], battleCardSize(unit), offset);
    if (!battleBoxFits(reserved, battleBounds(), protectedBoxes, 5 * K)) continue;
    protectedBoxes.push(reserved);
    if (distance < (fronts.get(unit.faction)?.distance ?? Infinity)) fronts.set(unit.faction, { y, color, outward, distance });
    const box = near ? reserved : battleBox([x, y], { w: 36 * K, h: 20 * K }, offset);
    const { w, h } = box;
    ctx.globalAlpha = opacity;
    ctx.fillStyle = color;
    ctx.fillRect(box.x, box.y, w, h);
    ctx.strokeStyle = '#FCF4E3'; ctx.lineWidth = 2.5 * K; ctx.strokeRect(box.x, box.y, w, h);
    if (!near) continue;
    if (unit.flag) {
      drawBattleFlag(unit.flag, box.x + 8 * K, box.y + 6 * K, 72 * K, 48 * K);
      ctx.fillStyle = '#E6D9BE'; ctx.fillRect(box.x + 86 * K, box.y + 6 * K, K, h - 12 * K);
    }
    text(unit.label, box.x + (unit.flag ? 102 : 12) * K, box.y + h / 2, { size: 28, color: '#fff', halo: null });
  }
  if (near) {
    ctx.globalAlpha = opacity * E(u, 0.31, 0.42);
    for (const { y, color, outward } of fronts.values()) {
      const centerY = contactY + clamp(y - contactY, -60 * K, 60 * K);
      const row = [68, 108, 148].flatMap((dx) => [0, 36, -36, 70, -70].map((dy) => ({
        x: contactX + (outward * dx - 27) * K, y: centerY + (dy - 11) * K, w: 54 * K, h: 22 * K,
      })))
        .find((box) => battleBoxFits(box, battleBounds(), protectedBoxes, 5 * K));
      if (!row) continue;
      for (const dx of [10, 27, 44]) battleInfantry(row.x + dx * K, row.y + 11 * K, color);
      protectedBoxes.push(row);
    }
  }
  ctx.restore();
}
// 固定交战预设。比例和时序只由播放时间与画面尺寸决定。
function drawEngagement(e, t) {
  if (t < e.t0 || t >= e.t1) return;
  const u = E(t, e.t0, e.t1);
  const opacity = easeOut(E(u, 0, 0.11)) * (1 - E(u, 0.87, 1));
  const [x, y] = P(...e.at);
  for (const line of e.frontLines || []) {
    const points = line.path.map((at) => P(...at));
    ctx.save(); ctx.globalAlpha = opacity; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.lineWidth = 9 * K; ctx.strokeStyle = '#FCF4E3'; ctx.stroke();
    ctx.lineWidth = 5 * K; ctx.strokeStyle = factionColor(line.faction); ctx.stroke();
    ctx.restore();
  }
  const atlas = cinematic();
  const variant = e.variant || 'front';
  const scaleName = e.scale || 'battle';
  const grand = scaleName === 'grand';
  const skirmish = scaleName === 'skirmish';
  const convoy = variant === 'column';
  const angle = variant === 'breach' ? -1.65 : variant === 'breakout' ? -0.85 : -0.40;
  const close = easeIO(E(u, 0.06, 0.42));
  const gap = 146 - close * 46;
  const scale = (atlas ? 1.38 : 1.28) * (grand ? 1.16 : skirmish ? 0.92 : 1);
  const rows = skirmish ? 1 : 2;
  const rowGap = grand ? 66 : 55;
  const rowOffset = (i) => (i - (rows - 1) / 2) * rowGap;
  const attacker = e.faction === 'red' ? 'red' : 'blue';
  const defender = attacker === 'red' ? 'blue' : 'red';
  const attackSign = attacker === 'red' ? -1 : 1;
  const marker = (faction, ...args) => {
    if (!e.units?.some((unit) => unit.faction === faction)) battleMarker(faction, ...args);
  };
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(K * scale, K * scale);
  ctx.globalAlpha = opacity;
  ctx.lineJoin = 'round';

  // 地图上的纸色接触区和边缘刻度，在烟尘散去后仍能辨认位置。
  let zone = 'rgba(238,211,161,0.34)';
  if (atlas) {
    const field = ctx.createRadialGradient(0, 0, 7, 0, 0, 129);
    field.addColorStop(0, 'rgba(160,93,45,0.24)');
    field.addColorStop(0.67, 'rgba(216,166,96,0.25)');
    field.addColorStop(1, 'rgba(216,166,96,0)');
    zone = field;
  }
  ctx.fillStyle = zone;
  ctx.strokeStyle = atlas ? 'rgba(124,77,36,0.76)' : 'rgba(119,83,43,0.62)';
  ctx.lineWidth = 1.8;
  ctx.setLineDash([5, 7]);
  ctx.beginPath();
  const zoneRx = grand ? 132 : skirmish ? 90 : 105;
  const zoneRy = grand ? 76 : skirmish ? 54 : 62;
  ctx.ellipse(0, 0, zoneRx, zoneRy, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([]);

  // 战役级画面：远处未散尽的烟尘与曳光，让主战场之外也有纵深。
  if (grand) {
    const srnd = mulberry32(6611 + rows);
    for (let k = 0; k < 4; k++) {
      const sx = (srnd() - 0.5) * 360, sy = (srnd() - 0.5) * 180;
      const r = 48 + srnd() * 36;
      const breathe = 0.55 + 0.45 * Math.sin(t * 1.9 + k * 1.7);
      const haze = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
      haze.addColorStop(0, 'rgba(70,55,40,' + (0.18 * breathe) + ')');
      haze.addColorStop(0.55, 'rgba(104,83,58,' + (0.1 * breathe) + ')');
      haze.addColorStop(1, 'rgba(104,83,58,0)');
      ctx.fillStyle = haze;
      ctx.fillRect(sx - r, sy - r, r * 2, r * 2);
    }
    const trnd = mulberry32(771);
    ctx.save();
    ctx.lineWidth = 1.6;
    for (let k = 0; k < 10; k++) {
      const phase = (t * 0.9 + k * 0.173) % 1;
      const y0 = (trnd() - 0.5) * 160;
      const x0 = -150 + trnd() * 300;
      const len = 22 + trnd() * 40;
      const dir = k % 2 ? 1 : -1;
      ctx.strokeStyle = 'rgba(255,214,130,' + (0.55 * (1 - phase)) + ')';
      ctx.beginPath();
      ctx.moveTo(x0 + dir * phase * 36, y0);
      ctx.lineTo(x0 + dir * (phase * 36 + len), y0 + (trnd() - 0.5) * 8);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (variant === 'assault') {
    for (let i = 0; i < rows; i++) {
      ctx.save();
      ctx.globalAlpha = opacity * E(u, 0.02 + i * 0.012, 0.2 + i * 0.012);
      marker(defender, -attackSign * (gap * 0.56), rowOffset(i) * 0.72, attackSign, { arrival: 1 });
      ctx.restore();
    }
    const waves = skirmish ? 1 : grand ? 3 : 2;
    for (let wave = 0; wave < waves; wave++) {
      for (let i = 0; i < rows; i++) {
        const adv = easeIO(E(u, 0.05 + wave * 0.05, 0.56 + wave * 0.05));
        const start = gap + 85 + wave * (grand ? 58 : 42);
        const end = gap * 0.62 + wave * 27;
        const dist = start + (end - start) * adv;
        const dx = attackSign * dist;
        const dy = rowOffset(i) + (wave - (waves - 1) / 2) * rowGap * 0.42;
        ctx.save();
        ctx.globalAlpha = opacity * easeOut(E(u, wave * 0.05, 0.2 + wave * 0.05)) * (1 - wave * 0.14);
        marker(attacker, dx, dy, -attackSign, { arrival: adv, trail: atlas, size: 1 - wave * 0.06 });
        ctx.restore();
      }
    }
  } else if (variant === 'pincer') {
    const n = skirmish ? 1 : 3;
    const rx = gap * 0.34, ry = gap * 0.4;
    for (let k = 0; k < n; k++) {
      const a = k * Math.PI * 2 / n + 0.35;
      const px = Math.cos(a) * rx, py = Math.sin(a) * ry;
      ctx.save();
      ctx.globalAlpha = opacity * E(u, 0.02 + k * 0.01, 0.18 + k * 0.01);
      marker(defender, px, py, px < 0 ? 1 : -1, { size: 0.82 });
      ctx.restore();
    }
    const wings = skirmish ? 1 : grand ? 3 : 2;
    for (const side of [-1, 1]) {
      for (let wave = 0; wave < wings; wave++) {
        for (let i = 0; i < rows; i++) {
          const adv = easeIO(E(u, 0.05 + wave * 0.05, 0.55 + wave * 0.05));
          const start = gap + 90 + wave * (grand ? 54 : 40);
          const end = gap * 0.46 + wave * 24;
          const dist = start + (end - start) * adv;
          const dx = side * dist;
          const dy = rowOffset(i) * (1 - wave * 0.16) + (wave - (wings - 1) / 2) * 11;
          ctx.save();
          ctx.globalAlpha = opacity * easeOut(E(u, wave * 0.05, 0.2 + wave * 0.05)) * (1 - wave * 0.12);
          marker(attacker, dx, dy, -side, { arrival: adv, trail: atlas, size: 1 - wave * 0.07 });
          ctx.restore();
        }
      }
    }
  } else if (variant === 'breakout') {
    const ringN = skirmish ? 3 : 4;
    const rx = gap * 0.86, ry = gap * 0.6;
    for (let k = 0; k < ringN; k++) {
      const a = k * Math.PI * 2 / ringN + 0.2;
      const px = Math.cos(a) * rx, py = Math.sin(a) * ry;
      if (px * attackSign > rx * 0.5) continue;
      ctx.save();
      ctx.globalAlpha = opacity * E(u, 0.02 + (k % 4) * 0.014, 0.2 + (k % 4) * 0.014);
      marker(defender, px, py, px < 0 ? 1 : -1, { size: 0.86 });
      ctx.restore();
    }
    for (let i = 0; i < rows; i++) {
      const adv = easeIO(E(u, 0.1 + i * 0.014, 0.72 + i * 0.014));
      const dist = 26 + (gap + 150) * adv;
      const dy = rowOffset(i) * (0.55 + 0.5 * adv);
      ctx.save();
      ctx.globalAlpha = opacity * E(u, 0.04 + i * 0.014, 0.22 + i * 0.014);
      marker(attacker, attackSign * dist, dy, attackSign, { arrival: adv, trail: atlas });
      ctx.restore();
    }
  } else {
    const columnFaction = atlas && e.faction === 'red' ? 'red' : 'blue';
    const extraWave = grand && variant !== 'column';
    for (const [side, faction] of [[-1, 'red'], [1, 'blue']]) {
      const waves = extraWave ? 2 : 1;
      for (let wave = 0; wave < waves; wave++) {
        for (let i = 0; i < rows; i++) {
          const vehicle = convoy && faction === columnFaction;
          const arrival = atlas ? easeIO(E(u, 0.05 + i * 0.032, 0.39 + i * 0.033)) : close;
          const waveOffset = (1 - close) * (i % 2 ? 10 : -5);
          const carry = atlas && variant === 'breach' && faction === columnFaction ? 58 * easeIO(E(u, 0.68, 0.91)) : 0;
          const dx = side * (gap + 26 * (close - arrival) + (vehicle ? i * 30 : Math.abs(i - (rows - 1) / 2) * (rows > 5 ? 15 : 20)) + waveOffset - carry + wave * (grand ? 75 : 0));
          const dy = vehicle ? i * -2 + 11 : rowOffset(i) + wave * rowGap * 0.85;
          ctx.save();
          if (atlas) ctx.globalAlpha = opacity * E(u, i * 0.024 + wave * 0.02, i * 0.024 + 0.12 + wave * 0.02) * (wave ? 0.7 : 1);
          marker(faction, dx, dy, -side, { vehicle, arrival, trail: atlas && !vehicle });
          ctx.restore();
        }
      }
    }
  }

  if (e.fire) {
    ctx.restore();
    drawAtlasSalvo(e, x, y, angle, t);
    return;
  }
  // 固定种子与时间采样保证同一场景逐帧可复现。
  const rnd = mulberry32(1847);
  const hits = skirmish ? 3 : grand ? 6 : 4;
  const spread = skirmish ? 150 : grand ? 330 : 235;
  for (let hit = 0; hit < hits; hit++) {
    const start = 0.34 + (0.36 * hit) / Math.max(1, hits - 1);
    const hx = (hit / Math.max(1, hits - 1) - 0.5) * spread + (rnd() - 0.5) * 14;
    const hy = (hit % 2 ? -1 : 1) * 25 + (rnd() - 0.5) * 16;
    const age = (u - start) / 0.32;
    const puffs = grand ? 10 : 7;
    for (let i = 0; i < puffs; i++) {
      const side = rnd() - 0.5, width = 11 + 17 * rnd(), rise = 22 + rnd() * 53;
      if (age <= 0 || age >= 1) continue;
      const px = hx + (side * 62 + 39) * age;
      const py = hy - rise * age;
      const radius = width * (0.55 + 1.22 * age);
      ctx.globalAlpha = opacity * (atlas ? 0.36 : 0.44) * E(age, 0, 0.2) * (1 - E(age, 0.48, 1));
      const dust = ctx.createRadialGradient(px, py, radius * 0.05, px, py, radius);
      dust.addColorStop(0, atlas ? (i % 2 ? '#534538' : '#6B523D') : '#51473D');
      dust.addColorStop(0.5, '#8A7660');
      dust.addColorStop(1, 'rgba(138,118,96,0)');
      ctx.fillStyle = dust;
      ctx.fillRect(px - radius, py - radius, radius * 2, radius * 2);
    }
    if (age >= 0 && age < 0.34) {
      const spark = age / 0.34;
      ctx.globalAlpha = opacity * (1 - spark);
      ctx.strokeStyle = atlas ? '#9D3E15' : '#AA5A26';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      for (let ray = 0; ray < 9; ray++) {
        const a = ray * Math.PI * 2 / 9 + hit * 0.28;
        const distance = (10 + 28 * easeOut(spark)) * (0.7 + (ray % 3) * 0.16);
        const dx = Math.cos(a), dy = Math.sin(a) * 0.62;
        ctx.moveTo(hx + dx * distance, hy + dy * distance);
        ctx.lineTo(hx + dx * (distance + 7 * (1 - spark)), hy + dy * (distance + 7 * (1 - spark)));
      }
      ctx.stroke();
    }
    if (age >= 0 && age < 0.26) {
      const flare = age / 0.26;
      const radius = 7 + 32 * easeOut(flare);
      ctx.globalAlpha = opacity * (1 - flare);
      ctx.strokeStyle = '#A76331';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(hx, hy, radius, radius * 0.62, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#FFE6A6';
      ctx.beginPath();
      ctx.arc(hx, hy, 7 * (1 - flare), 0, Math.PI * 2);
      ctx.fill();
      if (atlas) {
        ctx.strokeStyle = '#FAE1A6';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.ellipse(hx, hy, radius + 6, radius * 0.62 + 4, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function drawAircraftSilhouette(color, shade) {
  ctx.fillStyle = shade;
  ctx.strokeStyle = '#F7EED5';
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(32, 0); ctx.quadraticCurveTo(32, -4, 18, -5);
  ctx.lineTo(8, -8); ctx.lineTo(-4, -25); ctx.lineTo(-13, -25); ctx.lineTo(-7, -5);
  ctx.lineTo(-19, -4); ctx.lineTo(-25, -10); ctx.lineTo(-32, -10); ctx.lineTo(-29, 0);
  ctx.lineTo(-32, 10); ctx.lineTo(-25, 10); ctx.lineTo(-19, 4); ctx.lineTo(-7, 5);
  ctx.lineTo(-13, 25); ctx.lineTo(-4, 25); ctx.lineTo(8, 8); ctx.lineTo(18, 5);
  ctx.quadraticCurveTo(32, 4, 32, 0);
  ctx.closePath(); ctx.stroke(); ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.ellipse(8, 0, 7, 2.6, 0, 0, 2 * Math.PI); ctx.fill();
  ctx.strokeStyle = color; ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.moveTo(34, -8); ctx.lineTo(34, 8); ctx.stroke();
}

function drawAtlasAirSupport(e, t) {
  if (t < e.t0 || t >= e.t1) return;
  const u = E(t, e.t0, e.t1);
  const opacity = E(u, 0, 0.15) * (1 - E(u, 0.8, 1));
  const [x, y] = P(...e.at);
  const color = factionColor(e.faction);
  if (e.variant === 'support') {
    for (const [i, offset] of [-34, 31].entries()) {
      drawAtlasImpactBurst(x + offset * K, y + i * 21 * K, t - e.t0 - 1.68 - i * 0.22, 0.52, 4310 + i);
    }
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.49);
  ctx.scale(K, K);
  ctx.globalAlpha = opacity;
  ctx.lineCap = 'round';
  for (let i = 2; i >= 0; i--) {
    const phase = E(u, i * 0.048, 0.88 + i * 0.03);
    const px = -240 + 500 * phase - i * 29;
    const py = (i === 1 ? -43 : i === 2 ? 46 : 0) + Math.sin(phase * Math.PI) * -25;
    ctx.strokeStyle = 'rgba(250,245,223,.84)';
    ctx.lineWidth = 3.4;
    ctx.beginPath(); ctx.moveTo(px - 98, py); ctx.quadraticCurveTo(px - 64, py + 5, px - 35, py); ctx.stroke();
    ctx.save();
    ctx.translate(px + 10, py + 24);
    ctx.scale(i === 0 ? 1.06 : 0.9, i === 0 ? 1.06 : 0.9);
    ctx.globalAlpha = opacity * 0.19;
    drawAircraftSilhouette(color, '#3B3227');
    ctx.restore();
    ctx.save();
    ctx.translate(px, py);
    ctx.scale(i === 0 ? 1.06 : 0.9, i === 0 ? 1.06 : 0.9);
    drawAircraftSilhouette('#D6BA8B', color);
    ctx.restore();
  }
  ctx.restore();
}

function routeAnnotationBoxes(t, routes) {
  const boxes = [];
  const protectPath = (points, pad) => {
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i - 1], [x2, y2] = points[i];
      boxes.push({ x: Math.min(x1, x2) - pad, y: Math.min(y1, y2) - pad,
        w: Math.abs(x2 - x1) + pad * 2, h: Math.abs(y2 - y1) + pad * 2 });
    }
  };
  for (const [e, geometry] of routes) {
      const { pts } = geometry;
      const { tip } = geometry.head ?? geometry;
      const width = (e.width || 9) * K;
      protectPath(pts, width / 2 + 8 * K);
      if (e.arrowhead !== false) {
        const radius = width * 1.85 + 6 * K;
        boxes.push({ x: tip[0] - radius, y: tip[1] - radius, w: radius * 2, h: radius * 2 });
      }
  }
  for (const e of S.elements || []) {
    if (e.type === 'engagement' && t >= e.t0 && t < e.t1) {
      for (const line of e.frontLines || []) protectPath(line.path.map((at) => P(...at)), 7 * K);
    }
  }
  return boxes;
}
function drawSiege(s, t) {
  if (t < s.t0 || t > (s.t1 ?? Infinity)) return;
  const [x, y] = P(s.at[0], s.at[1]);
  const lat = s.at[1] * Math.PI / 180;
  const r = s.radiusKm * 1000 * CAM.s / (40075017 * Math.cos(lat));
  if (r < 6 * K) return;
  const a = easeOut(E(t, s.t0, s.t0 + 0.6)) * (s.t1 ? 1 - E(t, s.t1 - 0.3, s.t1) : 1);
  const color = factionColor(s.faction);
  ctx.save();
  ctx.globalAlpha = clamp(a, 0, 1);
  ctx.setLineDash([12 * K, 8 * K]);
  ctx.strokeStyle = '#FAF4E8'; ctx.lineWidth = 7 * K;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = 3.4 * K; ctx.stroke();
  ctx.setLineDash([]);
  // 向内的短齿表示围困方的阻击线
  const teeth = Math.max(12, Math.round(r / (14 * K)));
  ctx.lineWidth = 3 * K;
  ctx.beginPath();
  for (let i = 0; i < teeth; i++) {
    const ang = (i / teeth) * Math.PI * 2;
    ctx.moveTo(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
    ctx.lineTo(x + Math.cos(ang) * (r - 11 * K), y + Math.sin(ang) * (r - 11 * K));
  }
  ctx.stroke();
  if (s.label) text(s.label, x, y - r - 20 * K, { size: 22, color, align: 'center', haloW: 6 });
  ctx.restore();
}
function eventTagBox(m) {
  const [x, y] = P(m.at[0], m.at[1]);
  ctx.font = '700 ' + Math.round(24 * K) + 'px ' + FONT;
  const w = ctx.measureText(m.text).width + 30 * K, h = 40 * K;
  const cx = clamp(x, w / 2 + 40 * K, W - w / 2 - 40 * K);
  const cy = clamp(y - 46 * K, atlasY(250) * K, H - 520 * K);
  return { x: cx - w / 2 - 8 * K, y: cy - h / 2 - 8 * K, w: w + 16 * K, h: h + 16 * K };
}
function drawEventTag(m, t) {
  if (t < m.t0 || t > (m.t1 ?? Infinity)) return;
  const [x, y] = P(m.at[0], m.at[1]);
  const a = easeOut(E(t, m.t0, m.t0 + 0.3)) * (m.t1 ? 1 - E(t, m.t1 - 0.25, m.t1) : 1);
  const color = m.faction && m.faction !== 'dark' ? factionColor(m.faction) : '#864431';
  ctx.save();
  ctx.globalAlpha = clamp(a, 0, 1);
  ctx.font = '700 ' + Math.round(24 * K) + 'px ' + FONT;
  const w = ctx.measureText(m.text).width + 30 * K, h = 40 * K;
  const cx = clamp(x, w / 2 + 40 * K, W - w / 2 - 40 * K);
  const cy = clamp(y - 46 * K, atlasY(250) * K, H - 520 * K);
  ctx.strokeStyle = '#695843'; ctx.lineWidth = 2 * K;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(cx, cy + h / 2); ctx.stroke();
  ctx.translate(cx, cy); ctx.rotate(-0.09);
  ctx.fillStyle = color; roundRect(ctx, -w / 2, -h / 2, w, h, 5 * K); ctx.fill();
  ctx.fillStyle = '#FFF8EA'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(m.text, 0, 0);
  ctx.restore();
}
function drawDots(d, t) {
  if (t < d.t0 || t > (d.t1 ?? Infinity)) return;
  const [x, y] = P(d.at[0], d.at[1]);
  const lat = d.at[1] * Math.PI / 180;
  const spread = d.spreadKm * 1000 * CAM.s / (40075017 * Math.cos(lat));
  const color = factionColor(d.faction);
  const rnd = mulberry32(Math.round(d.at[0] * 1000) * 31 + Math.round(d.at[1] * 1000) * 17 + d.count);
  const a = easeOut(E(t, d.t0, d.t0 + 0.5)) * (d.t1 ? 1 - E(t, d.t1 - 0.3, d.t1) : 1);
  ctx.save();
  ctx.globalAlpha = clamp(a, 0, 1);
  ctx.strokeStyle = '#FAF4E8'; ctx.lineWidth = 1.6 * K;
  for (let i = 0; i < d.count; i++) {
    const ang = rnd() * Math.PI * 2, dist = Math.sqrt(rnd()) * spread;
    const px = x + Math.cos(ang) * dist, py = y + Math.sin(ang) * dist * 0.72;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(px, py, 5.2 * K, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}
function drawTimer(c, t, protectedBoxes) {
  if (t < c.t0 || t > (c.t1 ?? Infinity)) return;
  const a = easeOut(E(t, c.t0, c.t0 + 0.35)) * (c.t1 ? 1 - E(t, c.t1 - 0.3, c.t1) : 1);
  const [x, y] = P(c.at[0], c.at[1]);
  const w = 400 * K, h = 150 * K;
  const box = cinematic() ? atlasCardBox(x, y, w, h, protectedBoxes) : { x: clamp(x - w / 2, 24 * K, W - w - 24 * K), y: clamp(y - h - 60 * K, 190 * K, H - h - 420 * K), w, h };
  if (!box) return;
  protectedBoxes.push(box);
  const elapsed = Math.round(c.total * E(t, c.t0, c.t1 ?? c.t0 + 3.85));
  ctx.save();
  ctx.globalAlpha = clamp(a, 0, 1);
  ctx.strokeStyle = '#695843'; ctx.lineWidth = 2 * K;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(clamp(x, box.x + 14 * K, box.x + box.w - 14 * K), box.y + box.h); ctx.stroke();
  ctx.fillStyle = '#FFFDF7'; roundRect(ctx, box.x, box.y, box.w, box.h, 8 * K); ctx.fill();
  ctx.strokeStyle = 'rgba(134,68,49,0.55)'; ctx.lineWidth = 2 * K; ctx.stroke();
  text(c.title, box.x + box.w / 2, box.y + 38 * K, { size: 26, color: '#4D554E', align: 'center', halo: null });
  text(elapsed + ' / ' + c.total + ' ' + c.unit, box.x + box.w / 2, box.y + 98 * K, { size: 46, weight: 900, color: '#864431', align: 'center', halo: null });
  ctx.restore();
}
function insetFrameBox() {
  const inset = S.inset;
  if (!inset) return null;
  const size = 250 * K;
  return { x: W - size - 40 * K, y: atlasY(262) * K, w: size, h: size };
}
function drawInset(t) {
  const inset = S.inset;
  const box = insetFrameBox();
  if (!inset || !box || t < inset.t0 || t >= (inset.t1 ?? Infinity)) return;
  const savedCam = CAM, savedVB = VB;
  // 小地图固定覆盖整张底图范围，当前镜头用红框标出；预览与成片取景一致
  const [west, south, east, north] = inset.bbox;
  const [wx0, wy0] = merc(west, north, 0), [wx1, wy1] = merc(east, south, 0);
  const zoom = Math.log2(Math.min(box.w / Math.max(1e-6, wx1 - wx0), box.h / Math.max(1e-6, wy1 - wy0)));
  const center = [(west + east) / 2, (south + north) / 2];
  const s = worldSize(zoom);
  const [cx, cy] = merc(center[0], center[1], zoom);
  ctx.save();
  roundRect(ctx, box.x, box.y, box.w, box.h, 8 * K); ctx.clip();
  ctx.fillStyle = ATLAS.paper; ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.translate(box.x + box.w / 2 - W / 2, box.y + box.h / 2 - H / 2);
  CAM = { z: zoom, zl: zoom, s, lat: center[1], lon: center[0], cx, cy };
  const a0 = unproj(-60, -60), b0 = unproj(W + 60, H + 60);
  VB = [a0[0], b0[1], b0[0], a0[1]];
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const r of GEO.rivers || []) {
    ctx.strokeStyle = '#7196A0'; ctx.lineWidth = 1.6 * K;
    strokeLines(r.lines.map((L) => ({ c: L })), false);
  }
  ctx.fillStyle = ATLAS.ink;
  for (const p of PLACES) {
    if (!['city', 'town', 'pass'].includes(p.cls)) continue;
    const [px, py] = P(p.at[0], p.at[1]);
    if (px < box.x - 400 * K || px > box.x + box.w + 400 * K) continue;
    ctx.beginPath(); ctx.arc(px, py, (p.cls === 'city' ? 4 : 2.6) * K, 0, Math.PI * 2); ctx.fill();
  }
  // 当前镜头范围用红框标出
  const [vx0, vy0] = P(savedVB[0], savedVB[3]);
  const [vx1, vy1] = P(savedVB[2], savedVB[1]);
  ctx.strokeStyle = '#C8102E'; ctx.lineWidth = 2.6 * K;
  ctx.strokeRect(vx0, vy0, vx1 - vx0, vy1 - vy0);
  ctx.restore();
  CAM = savedCam; VB = savedVB;
  ctx.save();
  ctx.strokeStyle = 'rgba(46,39,30,0.55)'; ctx.lineWidth = 2 * K;
  roundRect(ctx, box.x, box.y, box.w, box.h, 8 * K); ctx.stroke();
  ctx.fillStyle = 'rgba(245,236,217,0.94)';
  ctx.fillRect(box.x, box.y, box.w, 34 * K);
  atlasText(inset.label || '战区位置', (box.x + box.w / 2) / K, (box.y + 17) / K, 19, 220, { align: 'center', color: '#282B24' });
  ctx.restore();
}
function drawAtlasProgress(p, t) {
  if (!p || t < p.t0 || t >= (p.t1 ?? Infinity)) return;
  const x0 = 82 * K, x1 = 730 * K, y = atlasY(14) * K;
  const span = (p.t1 - p.t0) || 1;
  const u = clamp((t - p.t0) / span, 0, 1);
  ctx.save();
  ctx.strokeStyle = 'rgba(90,81,69,0.32)'; ctx.lineWidth = 3 * K;
  ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
  ctx.strokeStyle = '#864431'; ctx.lineWidth = 4 * K;
  ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x0 + (x1 - x0) * u, y); ctx.stroke();
  for (const node of p.nodes) {
    const nx = x0 + (x1 - x0) * clamp((node.t - p.t0) / span, 0, 1);
    const done = t >= node.t;
    ctx.fillStyle = done ? '#864431' : '#F5ECD9';
    ctx.strokeStyle = '#864431'; ctx.lineWidth = 2 * K;
    ctx.beginPath(); ctx.arc(nx, y, 5.5 * K, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    atlasText(node.label, nx / K, (y / K) + 19, 15, 110, { align: 'center', color: done ? '#864431' : '#5A5145' });
  }
  ctx.restore();
}
function drawElements(t, routes, layoutOnly) {
  const el = S.elements || [];
  if (openingMapOnly(t)) return;
  if (!layoutOnly) {
    for (const e of el) if (e.type === 'riverGlow') drawRiverGlow(e, t);
    for (const e of el) if (e.type === 'trench') drawTrench(e, t);
    for (const e of el) if (e.type === 'siege') drawSiege(e, t);
    for (const e of el) if (e.type === 'dots') drawDots(e, t);
    for (const e of el) if (e.type === 'bridge') drawBridge(e, t);
    for (const e of el) if (e.type === 'wall') drawWall(e, t);
    for (const e of el) if (e.type === 'pulse') drawPulse(e, t);
    for (const e of el) if (e.type === 'mark') drawMark(e, t);
    for (const e of el) if (e.type === 'eventTag') drawEventTag(e, t);
    ctx.save();
    ctx.translate(...shakeAt(t));
    for (const e of el) if (e.type === 'artillery') drawArtillery(e, t);
    for (const e of el) if (e.type === 'squad') drawSquad(e, t);
    for (const e of el) if (e.type === 'smoke') drawSmoke(e, t);
    for (const e of el) if (e.type === 'engagement') drawEngagement(e, t);
    for (const e of el) if (e.type === 'airSupport') drawAtlasAirSupport(e, t);
    for (const e of S.explosions || []) drawExplosion(e, t);
    ctx.restore();
    for (const [arrow, geometry] of routes) drawArrow(arrow, t, geometry);
  }
  const protectedBoxes = [...FRAME_BOXES];
  for (const e of el) if (e.type === 'unit') drawUnit(e, t, protectedBoxes);
  for (const e of el) if (e.type === 'engagement') drawBattleUnits(e, t, protectedBoxes);
  if (layoutOnly) return;
  const chapter = (S.timestamp || []).find((entry) => t >= entry.t0 && t < entry.t1);
  for (const e of el) {
    if (e.type !== 'flag' || t < e.t0 || t > (e.t1 ?? Infinity)) continue;
    const position = arrivalFlagPosition(e, protectedBoxes);
    if (!position) continue;
    protectedBoxes.push(position.box);
    const currentDestination = [...routes.keys()].some((arrow) => arrow.t0 >= (chapter?.t0 ?? 0) &&
      arrow.path.some((point) => Math.abs(point[0] - e.at[0]) < 0.0001 && Math.abs(point[1] - e.at[1]) < 0.0001));
    const isOld = chapter && e.t0 < chapter.t0 && !currentDestination;
    drawFlag(e, t, position.x, position.y, isOld ? 0.52 : 1);
  }
  for (const e of el) if (e.type === 'card') drawCard(e, t, protectedBoxes);
  for (const e of el) if (e.type === 'timer') drawTimer(e, t, protectedBoxes);
}
function richLine(str, hl, cx, y, size, atlas = false) {
  const re = hl.length ? new RegExp('(' + hl.map(esc).join('|') + ')', 'g') : null;
  const parts = re ? str.split(re).filter((s) => s !== '') : [str];
  ctx.font = '900 ' + Math.round(size) + 'px ' + FONT;
  const ws = parts.map((p) => ctx.measureText(p).width);
  let x = cx - ws.reduce((a, b) => a + b, 0) / 2;
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  parts.forEach((p, i) => {
    const isHl = re && hl.includes(p);
    ctx.lineWidth = (atlas ? 8 : 6) * K;
    ctx.strokeStyle = 'rgba(250,249,245,0.97)';
    ctx.strokeText(p, x, y);
    ctx.fillStyle = isHl ? (atlas ? '#86392E' : STYLE.hl) : STYLE.ink;
    ctx.fillText(p, x, y);
    x += ws[i];
  });
}
function atlasText(value, x, y, size, maxWidth, options = {}) {
  const line = String(value ?? '');
  ctx.font = '700 ' + Math.round(size * K) + 'px ' + FONT;
  const width = ctx.measureText(line).width;
  const fit = width > 0 ? Math.min(1, maxWidth * K / width) : 1;
  return text(line, x * K, y * K, { size: size * fit, color: ATLAS.light, halo: null, ...options });
}
function drawAtlasHeader(t, chapter) {
  const bottom = atlasY(246);
  const header = ctx.createLinearGradient(0, 0, 0, bottom * K);
  const end = S.regionalOpening?.end ?? 0;
  const fade = 1 - E(t, end - 1.2, end);
  header.addColorStop(0, 'rgba(237,225,204,' + (1 - fade * 0.24) + ')');
  header.addColorStop(atlasY(75) / bottom, 'rgba(245,236,217,' + (1 - fade * 0.18) + ')');
  header.addColorStop(atlasY(212) / bottom, 'rgba(245,236,217,' + (0.96 - fade * 0.74) + ')');
  header.addColorStop(1, 'rgba(245,236,217,0)');
  ctx.fillStyle = header;
  ctx.fillRect(0, 0, W, bottom * K);
  const primary = '#282B24';
  const secondary = '#5A5145';
  const accent = '#864431';
  ctx.fillStyle = accent;
  ctx.fillRect(60 * K, atlasY(45) * K, 5 * K, 108 * K);
  atlasText(S.title, 82, atlasY(60), 29, 650, { color: accent });
  atlasText(chapter?.chapter || S.title, 82, atlasY(113), 45, 640, { color: primary });
  atlasText(chapter?.text, 82, atlasY(163), 25, 630, { color: secondary });
  if (S.watermark) atlasText(S.watermark, 82, atlasY(203), 18, 665, { color: secondary });
  drawAtlasProgress(S.progress, t);

  const legend = S.legend;
  if (!legend || t < legend.t0 || t >= (legend.t1 ?? Infinity)) return;
  ctx.save();
  ctx.fillStyle = 'rgba(98,76,47,0.32)';
  ctx.fillRect(775 * K, atlasY(54) * K, K, Math.min(200, 17 + 46 * legend.items.length) * K);
  legend.items.forEach((item, i) => {
    const y = atlasY(76 + i * 40);
    const fallback = item.color === FAC.red.color ? ATLAS.red : item.color === FAC.blue.color ? ATLAS.blue : item.color;
    const swatch = item.faction ? factionColor(item.faction) : fallback;
    if (item.kind === 'zone') {
      // 控制区图例与地图同一种画法：浅底 + 斜线 + 虚线边
      ctx.save();
      ctx.globalAlpha = 0.30; ctx.fillStyle = swatch;
      roundRect(ctx, 801 * K, (y - 8) * K, 28 * K, 16 * K, 2 * K); ctx.fill();
      ctx.clip();
      ctx.globalAlpha = 0.62; ctx.strokeStyle = swatch; ctx.lineWidth = 1.6 * K;
      ctx.beginPath();
      for (let hx = 793 * K; hx <= 831 * K; hx += 6 * K) { ctx.moveTo(hx, (y + 8) * K); ctx.lineTo(hx + 16 * K, (y - 8) * K); }
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = swatch; ctx.lineWidth = 2 * K; ctx.setLineDash([4 * K, 3 * K]);
      roundRect(ctx, 801 * K, (y - 8) * K, 28 * K, 16 * K, 2 * K); ctx.stroke();
      ctx.restore();
    } else {
      ctx.fillStyle = swatch;
      ctx.strokeStyle = 'rgba(46,39,30,0.28)';
      ctx.lineWidth = K;
      roundRect(ctx, 801 * K, (y - 6) * K, 28 * K, 12 * K, 2 * K);
      ctx.fill(); ctx.stroke();
    }
    atlasText(item.label, 844, y, 23, item.strength ? 101 : 172, { color: primary });
    if (item.strength) atlasText(item.strength, 1018, y, 19, 60, { align: 'right', color: secondary });
  });
  ctx.restore();
}
function drawAtlasCaption(c, t) {
  const alpha = easeOut(E(t, c.t0, c.t0 + 0.20)) * (1 - E(t, c.t1 - 0.14, c.t1));
  const size = (c.size || 54) * K;
  const lineStep = size * 1.23;
  const y = (S.captionY ?? 1510) * K;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = '900 ' + Math.round(size) + 'px ' + FONT;
  const widest = Math.max(...c.lines.map((line) => ctx.measureText(line).width));
  const fontSize = widest > 0 ? size * Math.min(1, (W - 172 * K) / widest) : size;
  c.lines.forEach((line, i) => richLine(line, c.hl || [], W / 2, y + i * lineStep, fontSize, true));
  ctx.restore();
}
function drawAtlasFooter() {
  const footer = ctx.createLinearGradient(0, H - 185 * K, 0, H);
  footer.addColorStop(0, 'rgba(32,38,33,0)');
  footer.addColorStop(0.73, 'rgba(32,38,33,0.97)');
  footer.addColorStop(1, '#202621');
  ctx.fillStyle = footer; ctx.fillRect(0, H - 185 * K, W, 185 * K);

  const cy = H / K - 97;
  ctx.strokeStyle = ATLAS.accent; ctx.lineWidth = 2 * K;
  ctx.beginPath();
  ctx.moveTo(66 * K, (cy + 10) * K);
  ctx.lineTo(75 * K, (cy - 10) * K);
  ctx.lineTo(84 * K, (cy + 10) * K);
  ctx.stroke();
  atlasText('北', 96, cy + 1, 19, 38, { color: ATLAS.light });

  const metersPerPixel = (40075017 / CAM.s) * Math.cos(CAM.lat * Math.PI / 180);
  const target = metersPerPixel * 155 * K;
  const unit = 10 ** Math.floor(Math.log10(target));
  const meters = [5, 2, 1].find((multiple) => multiple * unit <= target) * unit;
  const width = meters / metersPerPixel;
  const fx = W - 60 * K;
  const fy = (cy + 8) * K;
  ctx.beginPath(); ctx.moveTo(fx - width, fy - 6 * K); ctx.lineTo(fx - width, fy);
  ctx.lineTo(fx, fy); ctx.lineTo(fx, fy - 6 * K); ctx.stroke();
  atlasText(meters >= 1000 ? (meters / 1000) + ' km' : meters + ' m', 1020, cy - 13, 17, 124, { align: 'right', color: ATLAS.light });
}
function drawAtlasEnd(e, t) {
  if (!e || t < e.t0) return;
  const archivePhase = !!e.archive && t < (e.archiveEnd ?? e.t0);
  const statsPhase = !archivePhase && !e.summaryOnly && t < e.messageAt;
  const start = archivePhase ? e.t0 : (statsPhase || e.summaryOnly) ? (e.archiveEnd ?? e.t0) : (e.messageAt ?? e.t0);
  const cardHeight = archivePhase ? 150 + e.archive.rows.length * 76 : statsPhase ? 490 : e.summaryOnly ? 410 : 360;
  const cx = W / K / 2;
  const top = 660;
  const ink = '#252B27';
  const secondary = '#4D554E';

  ctx.save();
  ctx.globalAlpha = easeOut(E(t, start, start + 0.55));
  ctx.shadowColor = 'rgba(37,43,39,0.16)';
  ctx.shadowBlur = 22 * K;
  ctx.shadowOffsetY = 8 * K;
  ctx.fillStyle = '#FFFFFF';
  roundRect(ctx, 76 * K, top * K, (W - 152 * K), cardHeight * K, 14 * K);
  ctx.fill();
  ctx.shadowColor = 'transparent';

  if (archivePhase) {
    // 战局量化档案：历时、兵力、关键节点、损失与转折逐行对照
    atlasText(e.archive.title, cx, top + 78, 46, 810, { align: 'center', color: ink });
    ctx.fillStyle = 'rgba(134,68,49,0.45)';
    ctx.fillRect(140 * K, (top + 112) * K, (W - 280 * K), 2 * K);
    for (const [i, row] of e.archive.rows.entries()) {
      const baseline = top + 168 + i * 76;
      atlasText(row.label, 132, baseline, 30, 240, { color: '#864431' });
      atlasText(row.value, 396, baseline, 30, 560, { color: ink });
    }
  } else if (statsPhase) {
    atlasText('双方军队伤亡', cx, top + 88, 58, 810, { align: 'center', color: ink });
    for (const [i, item] of e.stats.entries()) {
      const baseline = top + 204 + i * 94;
      atlasText(item.label, 160, baseline, 38, 340, { color: secondary });
      atlasText(item.value, 920, baseline, 55, 385, { align: 'right', color: ink });
    }
    atlasText(e.statsNote, cx, top + 403, 26, 806, { align: 'center', color: secondary });
  } else {
    atlasText(e.line || S.title, cx, top + 92, 64, 810, { align: 'center', color: ink });
    if (e.context) atlasText(e.context, cx, top + 192, 38, 810, { align: 'center', color: secondary });
    if (e.sub) atlasText(e.sub, cx, top + (e.context ? 260 : 192), 36, 810, { align: 'center', color: secondary });
    if (e.summaryOnly) atlasText(e.statsNote, cx, top + 337, 27, 806, { align: 'center', color: secondary });
  }
  ctx.restore();
}

function drawCover(t) {
  const c = S.cover;
  if (!c) return;
  const alpha = 1 - E(t, c.t1 - 0.55, c.t1);
  if (alpha <= 0) return;
  const dark = cinematic();
  const ink = dark ? '#282B24' : STYLE.ink;
  const accent = dark ? '#864431' : STYLE.hl;
  const secondary = dark ? '#5A5145' : '#4B535A';
  const halo = dark ? '#F6F0E1' : '#FAF9F5';
  const cx = W / 2;
  ctx.save();
  ctx.globalAlpha = alpha;
  // 与正文同一张纸质地图：地图压成淡底，再叠纸色、颗粒与上下暗角。
  ctx.fillStyle = dark ? 'rgba(238,231,215,0.91)' : 'rgba(244,242,236,0.93)';
  ctx.fillRect(0, 0, W, H);
  if (TEX) {
    ctx.save();
    ctx.globalAlpha = alpha * 0.7;
    ctx.drawImage(TEX, 0, 0);
    ctx.restore();
  }
  const vignette = ctx.createLinearGradient(0, 0, 0, H);
  vignette.addColorStop(0, 'rgba(255,247,228,0.32)');
  vignette.addColorStop(0.55, 'rgba(255,255,255,0)');
  vignette.addColorStop(1, 'rgba(60,50,30,0.2)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = dark ? 'rgba(98,76,47,0.35)' : 'rgba(22,24,28,0.22)';
  ctx.lineWidth = 1.5 * K;
  ctx.strokeRect(58 * K, 86 * K, W - 116 * K, H - 172 * K);

  text('历史战役地图', cx, 268 * K, { size: 27, weight: 700, color: accent, align: 'center', halo, haloW: 6 });
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2 * K;
  ctx.beginPath();
  ctx.moveTo(cx - 250 * K, 268 * K); ctx.lineTo(cx - 130 * K, 268 * K);
  ctx.moveTo(cx + 130 * K, 268 * K); ctx.lineTo(cx + 250 * K, 268 * K);
  ctx.stroke();

  const chars = Array.from(c.title || S.title || '');
  let lines = [chars.join('')];
  if (chars.length > 7) {
    const half = Math.ceil(chars.length / 2);
    lines = [chars.slice(0, half).join(''), chars.slice(half).join('')];
  }
  const widest = Math.max(...lines.map((line) => Array.from(line).length), 1);
  const titleSize = clamp(Math.floor(840 / widest), 62, 116);
  const step = titleSize * 1.16;
  const top = 790 - (lines.length - 1) * step / 2;
  lines.forEach((line, i) => text(line, cx, (top + i * step) * K, {
    size: titleSize, weight: 900, color: ink, align: 'center', halo, haloW: 8,
  }));
  const ruleY = top + (lines.length - 1) * step + titleSize * 0.95;
  ctx.fillStyle = accent;
  ctx.fillRect(cx - 58 * K, (ruleY - 2) * K, 116 * K, 5 * K);
  let y = ruleY + 78;
  if (c.date) {
    text(c.date, cx, y * K, { size: 40, color: secondary, align: 'center', halo, haloW: 6 });
    y += 74;
  }
  if (c.subtitle) text(c.subtitle, cx, y * K, { size: 34, weight: 500, color: secondary, align: 'center', halo, haloW: 6 });

  if (c.watermark) text(c.watermark, cx, (H / K) - 196, { size: 22, weight: 500, color: secondary, align: 'center', halo, haloW: 4 });
  text('战史地图推演', cx, (H / K) - 142, { size: 19, color: accent, align: 'center', halo, haloW: 4 });
  ctx.restore();
}
function drawAtlasHUD(t) {
  const chapter = (S.timestamp || []).find((c) => t >= c.t0 && t < c.t1);
  drawAtlasHeader(t, chapter);
  drawAtlasFooter();
  const ending = S.end && t >= S.end.t0;
  const caption = (S.captions || []).find((c) => t >= c.t0 && t < c.t1);
  if (ending) drawAtlasEnd(S.end, t);
  else if (caption) drawAtlasCaption(caption, t);
}
function drawHUD(t) {
  const ts = (S.timestamp || []).find((x) => t >= x.t0 && t < x.t1);
  if (S.presentation === 'briefing') {
    const fade = ctx.createLinearGradient(0, 0, 0, 230 * K);
    fade.addColorStop(0, 'rgba(252,251,247,0.98)');
    fade.addColorStop(0.72, 'rgba(252,251,247,0.95)');
    fade.addColorStop(1, 'rgba(252,251,247,0)');
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, W, 230 * K);
    ctx.fillStyle = '#9D332D';
    ctx.fillRect(46 * K, 46 * K, 6 * K, 93 * K);
    text(S.title, 68 * K, 62 * K, { size: 27, halo: null });
    if (ts) {
      text(ts.text, 68 * K, 112 * K, { size: 39, halo: null });
      text(ts.chapter, 68 * K, 155 * K, { size: 24, color: '#4B535A', halo: null });
    }
    if (S.watermark) text(S.watermark, 68 * K, 192 * K, { size: 20, color: '#565B61', halo: null });
  } else if (ts) {
    const w = text(ts.text, 46 * K, 96 * K, { size: 46, weight: 900, haloW: 7 });
    ctx.fillStyle = STYLE.ink; ctx.fillRect(46 * K, 128 * K, w, 3.5 * K);
    if (S.watermark) text(S.watermark, 46 * K, 158 * K, { size: 21, weight: 500, color: 'rgba(22,24,28,0.55)', haloW: 4 });
  }
  const lg = S.legend;
  if (lg && t >= lg.t0 && t <= (lg.t1 ?? Infinity)) {
    const a = easeOut(E(t, lg.t0, lg.t0 + 0.4)) * (lg.t1 ? 1 - E(t, lg.t1 - 0.3, lg.t1) : 1);
    const fs = 24 * K, rowH = 42 * K, pad = 16 * K;
    ctx.save(); ctx.globalAlpha = clamp(a, 0, 1);
    ctx.font = '700 ' + Math.round(fs) + 'px ' + FONT;
    const w = Math.max(...lg.items.map((it) => ctx.measureText(it.label).width + (it.strength ? ctx.measureText(it.strength).width + 14 * K : 0))) + 110 * K;
    const h = pad * 2 + lg.items.length * rowH, x = W - w - 40 * K, y = 72 * K;
    if (S.presentation !== 'briefing') {
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; roundRect(ctx, x, y, w, h, 8 * K); ctx.fill();
      ctx.strokeStyle = 'rgba(22,24,28,0.28)'; ctx.lineWidth = 1.5 * K; ctx.stroke();
    }
    lg.items.forEach((it, i) => {
      const yy = y + pad + (i + 0.5) * rowH;
      ctx.fillStyle = it.color; ctx.fillRect(x + pad, yy - 8 * K, 36 * K, 16 * K);
      ctx.fillStyle = STYLE.ink; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(it.label, x + pad + 48 * K, yy);
      if (it.strength) { ctx.textAlign = 'right'; ctx.fillStyle = it.color; ctx.fillText(it.strength, x + w - pad, yy); }
    });
    ctx.restore();
  }
  const c = (S.captions || []).find((x) => t >= x.t0 && t < x.t1);
  if (c) {
    const a = E(t, c.t0, c.t0 + 0.16) * (1 - E(t, c.t1 - 0.14, c.t1));
    const size = (c.size || (S.presentation === 'briefing' ? 54 : 62)) * K;
    const y0 = (S.captionY ?? (S.presentation === 'briefing' ? 1510 : 1250)) * K, lh = size * 1.3;
    ctx.save(); ctx.globalAlpha = clamp(a, 0, 1);
    // 纸色衬底：等高线密集处字幕不再糊在一起
    ctx.font = '900 ' + Math.round(size) + 'px ' + FONT;
    const bw = Math.max(...c.lines.map((ln) => ctx.measureText(ln).width)) + 56 * K;
    const bh = (c.lines.length - 1) * lh + size + 34 * K, bx = W / 2 - bw / 2, by = y0 - size / 2 - 17 * K;
    ctx.save();
    ctx.shadowColor = 'rgba(244,242,236,0.95)'; ctx.shadowBlur = (S.presentation === 'briefing' ? 34 : 26) * K;
    ctx.fillStyle = 'rgba(247,245,239,0.82)';
    roundRect(ctx, bx, by, bw, bh, 16 * K); ctx.fill();
    ctx.restore();
    if (S.presentation !== 'briefing') {
      ctx.strokeStyle = 'rgba(22,24,28,0.14)'; ctx.lineWidth = 1.5 * K;
      roundRect(ctx, bx, by, bw, bh, 16 * K); ctx.stroke();
    }
    c.lines.forEach((ln, i) => richLine(ln, c.hl || [], W / 2, y0 + i * lh, size));
    ctx.restore();
  }
  const e = S.end;
  if (e && t >= e.t0) {
    const u = easeIO(E(t, e.t0, e.t0 + 0.9));
    let y = (e.y || 760) * K;
    if (e.stats) {
      const pw = 720 * K, ph = 40 * K + e.stats.length * 76 * K, px = (W - pw) / 2, py = y;
      ctx.save(); ctx.globalAlpha = u;
      ctx.fillStyle = 'rgba(18,22,30,0.9)'; roundRect(ctx, px, py, pw, ph, 12 * K); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 1.5 * K; ctx.stroke();
      e.stats.forEach((s, i) => {
        const yy = py + 20 * K + (i + 0.5) * 76 * K;
        ctx.font = '700 ' + Math.round(30 * K) + 'px ' + FONT; ctx.fillStyle = 'rgba(255,255,255,0.82)'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(s.label, px + 36 * K, yy);
        ctx.font = '900 ' + Math.round(52 * K) + 'px ' + FONT; ctx.fillStyle = s.color || STYLE.hl; ctx.textAlign = 'right';
        ctx.fillText(s.value, px + pw - 36 * K, yy);
      });
      ctx.restore();
      y += ph + 90 * K;
    }
    if (e.line) { ctx.save(); ctx.globalAlpha = u; text(e.line, W / 2, y, { size: e.lineSize || 58, weight: 900, align: 'center' }); ctx.restore(); }
    if (e.sub) { ctx.save(); ctx.globalAlpha = u * 0.8; text(e.sub, W / 2, y + 90 * K, { size: 26, weight: 500, align: 'center' }); ctx.restore(); }
  }
}

function openingMapOnly(t) {
  return cinematic() && t < (S.deploymentAt ?? -Infinity);
}

window.renderFrame = (t, layoutOnly = false) => {
  const c = camAt(t);
  CAM = { z: c.zoom, zl: c.zl, s: worldSize(c.zoom), lat: c.lat, lon: c.lon };
  const [cx, cy] = merc(c.lon, c.lat, CAM.z);
  CAM.cx = cx; CAM.cy = cy;
  const a = unproj(-60, -60), b = unproj(W + 60, H + 60);
  VB = [a[0], b[1], b[0], a[1]];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  const routes = arrowFrameGeometry(t);
  FRAME_BOXES = routeAnnotationBoxes(t, routes);
  const insetBox = insetFrameBox();
  if (insetBox) FRAME_BOXES.push(insetBox);
  // 事件标签先占位，地名和卡片会自动避开它
  for (const e of S.elements || []) {
    if (e.type === 'eventTag' && t >= e.t0 && t <= (e.t1 ?? Infinity)) FRAME_BOXES.push(eventTagBox(e));
  }
  if (!layoutOnly) {
    drawPaper(); drawHillshade(); drawContours();
    if (cinematic()) { drawAtlasWoods(); drawGraticule(); }
    drawRegionalWater(); drawRivers(); drawRoads(); drawGround(t);
  }
  let controlLabels = cinematic() && !openingMapOnly(t) ? drawAtlasControlZones(t) : [];
  let placeLabels = [];
  if (cinematic()) {
    if (!layoutOnly) drawAtlasTerrain();
    drawAtlasLandmarks();
    drawAtlasCities(t);
    placeLabels = layoutAtlasPlaces(t);
    controlLabels = controlLabels.flatMap((label) => {
      if (label.fade <= 0.02) return [];
      const original = { x: label.x - label.width / 2, y: label.y - 20 * K, w: label.width, h: 40 * K };
      const box = annotationFree(original, FRAME_BOXES) ? original : atlasCardBox(label.x, label.y, original.w, original.h, FRAME_BOXES, 24);
      if (!box) return [];
      FRAME_BOXES.push(box);
      return [{ ...label, x: box.x + box.w / 2, y: box.y + box.h / 2 }];
    });
  } else if (!layoutOnly) drawPlaces(t);
  if (layoutOnly) { drawElements(t, routes, true); return true; }
  drawRegionalLabels(t);
  drawElements(t, routes, false);
  drawAtlasPlaces(placeLabels, t);
  drawAtlasControlLabels(controlLabels);
  drawInset(t);
  const cover = S.cover;
  const hudVisible = !cover || t >= cover.t1 - 0.55;
  if (hudVisible) {
    if (cinematic()) drawAtlasHUD(t);
    else drawHUD(t);
  }
  if (cover && t < cover.t1) drawCover(t);
  return true;
};
window.grab = (q) => cv.toDataURL('image/jpeg', q || 0.92);
const sendFrameCanvas = document.createElement('canvas');
sendFrameCanvas.width = W;
sendFrameCanvas.height = H;
const sendFrameContext = sendFrameCanvas.getContext('2d', { willReadFrequently: true });
window.sendFrame = async (index, endpoint) => {
  window.renderFrame(index / S.fps);
  sendFrameContext.drawImage(cv, 0, 0);
  const rgba = sendFrameContext.getImageData(0, 0, W, H).data;
  const response = await fetch(endpoint, { method: 'POST', body: rgba, headers: { 'Content-Type': 'application/octet-stream' } });
  if (!response.ok) throw new Error('FFmpeg 帧传输失败：' + response.status);
};

// ---- 成片直出：WebCodecs H.264 编码（样本交给 encode.mjs 封装成 MP4，不经过 JPEG 与 ffmpeg） ----
let ENC = null;
const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const toU8 = (d) => (d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
window.encoderSetup = async (bitrate) => {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return { ok: false, reason: '浏览器不支持 WebCodecs' };
  for (const hardwareAcceleration of ['no-preference', 'prefer-software']) {
    for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.420028']) {
      const cfg = { codec, width: W, height: H, bitrate, framerate: S.fps, latencyMode: 'quality', avc: { format: 'avc' }, hardwareAcceleration };
      try {
        if (!(await VideoEncoder.isConfigSupported(cfg)).supported) continue;
        const st = { enc: null, queue: [], avcC: null, colorSpace: null, err: null };
        st.enc = new VideoEncoder({
          output: (chunk, meta) => {
            const dc = meta && meta.decoderConfig;
            if (dc && dc.description && !st.avcC) st.avcC = toU8(dc.description);
            if (dc && dc.colorSpace && !st.colorSpace) st.colorSpace = { primaries: dc.colorSpace.primaries, transfer: dc.colorSpace.transfer, matrix: dc.colorSpace.matrix, fullRange: dc.colorSpace.fullRange };
            const buf = new Uint8Array(chunk.byteLength); chunk.copyTo(buf);
            st.queue.push({ ts: chunk.timestamp, key: chunk.type === 'key', b64: toB64(buf) });
          },
          error: (e) => { st.err = e; },
        });
        st.enc.configure(cfg);
        ENC = st;
        return { ok: true, codec, hardwareAcceleration };
      } catch (e) { /* 换下一个配置 */ }
    }
  }
  return { ok: false, reason: '没有可用的 H.264 编码配置' };
};
window.encoderFrame = async (i, base) => {
  const st = ENC;
  if (!st) throw new Error('编码器未初始化');
  if (st.err) throw st.err;
  window.renderFrame(i / S.fps);
  const vf = new VideoFrame(cv, { timestamp: Math.round((i - base) * 1e6 / S.fps), duration: Math.round(1e6 / S.fps) });
  st.enc.encode(vf, { keyFrame: (i - base) % (S.fps * 2) === 0 });
  vf.close();
  while (st.enc.encodeQueueSize > 2) await new Promise((r) => setTimeout(r, 2));
  return st.queue.length;
};
window.encoderTake = () => {
  const st = ENC;
  return { chunks: st.queue.splice(0), avcC: st.avcC ? toB64(st.avcC) : null, colorSpace: st.colorSpace, err: st.err ? String(st.err) : null };
};
window.encoderFinish = async () => { await ENC.enc.flush(); ENC.enc.close(); return window.encoderTake(); };


(async function init() {
  const sceneUrl = Q.get('scene');
  S = await (await fetch(sceneUrl)).json();
  const flags = new Set((S.elements || []).filter((element) => element.type === 'engagement')
    .flatMap((element) => (element.units || []).map((unit) => unit.flag)).filter((flag) => flag && flag !== 'red-army-1934'));
  await Promise.all([...flags].map(async (flag) => {
    if (!/^flags\/[a-z0-9_-]+\.png$/i.test(flag)) throw new Error('无效的单集军旗路径：' + flag);
    const image = new Image();
    image.src = new URL(flag, new URL(sceneUrl, location.href)).href;
    try { await image.decode(); } catch { throw new Error('军旗图像加载失败：' + flag); }
    if (Math.min(image.naturalWidth, image.naturalHeight) < 48) throw new Error('军旗图像的短边不足 48 px：' + flag);
    BATTLE_FLAGS.set(flag, image);
  }));
  const geoUrl = new URL(S.geo, new URL(sceneUrl, location.href));
  GEO = await (await fetch(geoUrl)).json();
  if (S.regionalOpening) {
    const source = S.regionalOpening.water;
    const url = source === 'lower-yangtze' ? new URL('maps/lower-yangtze-water.json', location.href) : new URL(source, new URL(sceneUrl, location.href));
    const response = await fetch(url);
    if (!response.ok) throw new Error('区域底图加载失败：' + url);
    const data = await response.json();
    if (!data.water?.length || !Array.isArray(data.rivers)) throw new Error('区域底图缺少有效水域轮廓');
    const attribution = source === 'lower-yangtze' ? 'OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors' : data.attribution;
    if (typeof attribution !== 'string' || !attribution.trim()) throw new Error('区域底图缺少数据署名');
    REGIONAL_WATER = { water: buildWaterPath(data.water, true), rivers: buildWaterPath(data.rivers, false), attribution };
  }
  AREAS = await Promise.all(GEO.areas.map(async (a) => {
    const img = new Image(); img.src = new URL(a.hillshade, geoUrl).href; await img.decode();
    const maxStep = Math.max(...a.contours.map((c) => c.step));
    const groups = a.contours.map((c) => ({
      step: c.step, minZoom: c.minZoom, index: c.step === maxStep,
      lines: c.lines.map((L) => { let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9; for (let i = 0; i < L.length; i += 2) { if (L[i] < x1) x1 = L[i]; if (L[i] > x2) x2 = L[i]; if (L[i + 1] < y1) y1 = L[i + 1]; if (L[i + 1] > y2) y2 = L[i + 1]; } return { c: L, x1, y1, x2, y2 }; }),
    }));
    return { ...a, img, groups };
  }));
  AREAS.sort((p, q) => p.z - q.z);
  if (cinematic()) {
    RELIEF = document.createElement('canvas');
    RELIEF.width = W; RELIEF.height = H;
    RELIEF.getContext('2d').imageSmoothingQuality = 'high';
    for (const area of AREAS.slice(1)) area.relief = featherRelief(area.img);
    const woods = S.atlas?.woods || [];
    if (woods.length) {
      const slopeAreas = AREAS.filter((area) => area.woodSlope).reverse();
      const slopes = await Promise.all(slopeAreas.map(async (area) => {
        const image = new Image();
        image.src = new URL(area.woodSlope, geoUrl).href;
        await image.decode();
        const tile = document.createElement('canvas');
        tile.width = image.naturalWidth; tile.height = image.naturalHeight;
        const layer = tile.getContext('2d');
        layer.drawImage(image, 0, 0);
        const [left, top] = merc(area.bbox[0], area.bbox[3], 0);
        const [right, bottom] = merc(area.bbox[2], area.bbox[1], 0);
        return { left, top, right, bottom, width: tile.width, height: tile.height,
          data: layer.getImageData(0, 0, tile.width, tile.height).data };
      }));
      WOOD_TEXTURES = woods.map((patch, index) => makeWoodsTexture(patch, index, slopes));
    }
  }
  PLACES = (GEO.places || []).map((place) => ({
    ...place, cityStyle: S.cityStyles ? S.cityStyles[place.name] : place.cityStyle,
  }));
  await document.fonts.load('700 40px "Noto Sans SC"', '沙盘推演');
  await document.fonts.load('900 40px "Noto Sans SC"', '沙盘推演');
  TEX = makeTexture();
  prepareArrowLanes();
  for (const engagement of (S.elements || []).filter((element) => element.type === 'engagement' && element.units?.length)) {
    battlePlanning = { engagement, frames: [] };
    const length = engagement.t1 - engagement.t0;
    const times = new Set(Array.from({ length: 21 }, (_, i) => engagement.t0 + length * i / 21));
    times.add(engagement.t0 + length * 0.63);
    for (const element of S.elements || []) {
      for (const time of [element.t0, element.t1, element.t2]) {
        if (time > engagement.t0 && time < engagement.t1) times.add(Math.min(engagement.t1 - 0.001, time + 0.03));
      }
    }
    for (const time of [...times].sort((a, b) => a - b)) window.renderFrame(time, true);
    const plan = planBattleCards(engagement.units, engagement.units.map(battleCardSize), battlePlanning.frames, battleBounds(), K);
    const missing = engagement.units.filter((_, index) => !plan.some((stage) => stage.slots.has(index)));
    if (missing.length) window.layoutWarnings.push('交战牌无安全位置，须调整镜头或出场时序：' + missing.map((unit) => unit.label).join('、'));
    BATTLE_PLANS.set(engagement, plan);
    battlePlanning = null;
  }
  window.READY = true;
})().catch((e) => { window.INIT_ERROR = String(e && e.stack || e); });
