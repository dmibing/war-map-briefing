#!/usr/bin/env node
// 地名坐标查询：Photon → Nominatim → Overpass 地名节点，逐级兜底（三个都是 OpenStreetMap 数据，无需凭据）。
// 查到的坐标填进 episode.json 的 places[].at
// 用法: node geocode.mjs "地名" [--bbox 西,南,东,北] [--limit 5] [--json] [--source photon|nominatim|overpass]
const args = process.argv.slice(2);
if (!args[0]) { console.error('用法: node geocode.mjs "地名" [--bbox 西,南,东,北] [--limit 5] [--json] [--source photon|nominatim|overpass]'); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const q = args[0], limit = Math.max(1, Number(opt('--limit', 5)));
const bbox = opt('--bbox', '');
const [bw, bs, be, bn] = bbox ? bbox.split(',').map(Number) : [73.5, 18, 135, 54];
const UA = { 'user-agent': 'war-map-briefing/1.0 (local map render)' };
const round = (v) => +Number(v).toFixed(5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function getJson(url, init, ms) {
  const r = await fetch(url, { ...init, headers: { ...UA, ...(init && init.headers) }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

const SOURCES = {
  photon: async () => {
    const j = await getJson('https://photon.komoot.io/api/?q=' + encodeURIComponent(q) + '&limit=' + limit + (bbox ? '&bbox=' + bbox : ''), null, 25000);
    return (j.features || []).map((f) => {
      const p = f.properties || {};
      return { name: p.name || '', detail: [p.county, p.city, p.state, p.country].filter(Boolean).join(' / '), kind: p.osm_value || '', at: f.geometry.coordinates.map(round) };
    });
  },
  nominatim: async () => {
    const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=' + limit + '&q=' + encodeURIComponent(q) + (bbox ? '&viewbox=' + [bw, bn, be, bs].join(',') + '&bounded=1' : '');
    const j = await getJson(url, null, 25000);
    return (j || []).map((x) => ({ name: x.name || String(x.display_name || '').split(',')[0], detail: x.display_name || '', kind: [x.category, x.type].filter(Boolean).join(':'), at: [round(x.lon), round(x.lat)] }));
  },
  overpass: async () => {
    const ql = 'nwr["name"~"^' + reEsc(q) + '$"](' + bs + ',' + bw + ',' + bn + ',' + be + ');out center ' + limit + ';';
    const j = await getJson('https://overpass.openstreetmap.fr/api/interpreter', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(ql) }, 40000);
    return (j.elements || []).map((el) => {
      const t = el.tags || {};
      const c = el.type === 'node' ? [el.lon, el.lat] : el.center ? [el.center.lon, el.center.lat] : null;
      return { name: t.name || '', detail: [t.county, t.city, t.state, t.country].filter(Boolean).join(' / '), kind: t.place || t.historic || t.tourism || t.natural || t.waterway || t.highway || el.type, at: c ? c.map(round) : null };
    }).filter((x) => x.at);
  },
};

const order = ['photon', 'nominatim', 'overpass'];
const want = opt('--source', '');
const chain = want ? [want] : order;
const tried = [];
let rows = null, used = null;
for (const name of chain) {
  if (!SOURCES[name]) { console.error('不认识的来源：' + name + '（可选 photon / nominatim / overpass）'); process.exit(2); }
  for (let i = 0; i < 2 && !rows; i++) {
    try {
      const got = await SOURCES[name]();
      tried.push(name + (got.length ? '：' + got.length + ' 条' : '：无结果'));
      if (got.length) { rows = got; used = name; }
      else break;
    } catch (e) {
      tried.push(name + '：' + (e && e.message || e));
      if (i === 0) await sleep(1200);
    }
  }
  if (rows) break;
}

if (!rows) {
  if (args.includes('--json')) console.log(JSON.stringify([]));
  else {
    console.log('没有查到「' + q + '」的坐标。已尝试：');
    for (const t of tried) console.log('  ' + t);
    console.log('换个写法（去掉后缀、加上「镇 / 县 / 渡口」）、放宽 --bbox，或用网络搜索查坐标后手工填进 places[].at。');
  }
  process.exitCode = 1;
} else {
  if (args.includes('--json')) console.log(JSON.stringify(rows.map((x) => ({ ...x, source: used }))));
  else {
    console.log('来源 ' + used + '（' + q + '）');
    rows.forEach((x, k) => console.log((k + 1) + '. ' + x.name + '  [' + x.at + ']  ' + x.kind + '  ' + x.detail));
    if (used !== 'photon') console.log('（Photon 不可用或无结果，已自动换源）');
  }
  process.exitCode = 0;
}
