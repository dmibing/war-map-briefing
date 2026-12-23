#!/usr/bin/env node
// 环境自检：浏览器负责 Canvas 绘制，FFmpeg 优先编码，WebCodecs 备用。
// 用法: node doctor.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, findBrowser } from './lib/cdp.mjs';
import { serve } from './lib/serve.mjs';
import { findFfmpeg } from './lib/ffmpeg.mjs';

const engineDir = path.dirname(fileURLToPath(import.meta.url));
const rows = [];
const add = (ok, name, detail, fatal = true) => rows.push({ ok, name, detail, fatal });
const major = Number(process.versions.node.split('.')[0]);
add(major >= 22, 'Node ≥ 22（内置 WebSocket）', '当前 ' + process.version);

let exe = null;
try { exe = findBrowser(); add(true, '浏览器（Chrome / Edge）', exe); }
catch (e) { add(false, '浏览器（Chrome / Edge）', e.message); }

const font = path.join(engineDir, 'fonts', 'NotoSansSC-Bold.otf');
add(fs.existsSync(font), '内置中文字体', font);

const ffmpeg = await findFfmpeg();
add(Boolean(ffmpeg), 'FFmpeg H.264 编码器', ffmpeg || '未找到 libx264，将检查 WebCodecs', false);
if (exe && !ffmpeg) {
  const srv = await serve({ engineDir, epDir: engineDir });
  const b = await launch({ width: 640, height: 360 });
  try {
    await b.goto('http://127.0.0.1:' + srv.port + '/engine/probe.html');
    const r = await b.evaluate(`(async () => {
      if (typeof VideoEncoder === 'undefined') return { ok: false, reason: '页面没有 VideoEncoder' };
      for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.420028']) {
        try { if ((await VideoEncoder.isConfigSupported({ codec, width: 1080, height: 1920, bitrate: 1e7, framerate: 30, avc: { format: 'avc' } })).supported) return { ok: true, codec }; } catch (e) {}
      }
      return { ok: false, reason: '没有可用的 H.264 编码配置' };
    })()`, true);
    add(r.ok, 'WebCodecs H.264 编码器', r.ok ? r.codec + '（备用）' : r.reason);
  } catch (e) { add(false, 'WebCodecs H.264 编码器', String(e && e.message || e)); }
  finally { await b.close(); srv.close(); }
}

try {
  const r = await fetch('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/838/430.png', { method: 'HEAD' });
  add(r.ok, '高程瓦片源（AWS Terrain Tiles）', 'HTTP ' + r.status, false);
} catch (e) { add(false, '高程瓦片源（AWS Terrain Tiles）', '连不上：' + (e && e.message || e) + '（已有 geo/cache 的单集不受影响）', false); }

for (const r of rows) console.log((r.ok ? '  通过  ' : r.fatal ? '  失败  ' : '  警告  ') + r.name + '：' + r.detail);
const bad = rows.filter((r) => !r.ok && r.fatal);
console.log(bad.length ? '环境不满足：' + bad.length + ' 项失败' : '环境就绪');
process.exitCode = bad.length ? 1 : 0;
