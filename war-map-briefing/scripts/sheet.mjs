#!/usr/bin/env node
// 从成片 MP4 抽帧拼联系表：浏览器解码成片，不依赖 ffmpeg。终审看的是真文件，不是重新渲染的静帧。
// 用法: node sheet.mjs <episode_dir|mp4> [--video <mp4>] [--frames 10] [--times 1,2.5,8] [--cols 10] [--tile 216] [--out <jpg>] [--no-label] [--opening-stills] [--opening-times a,b] [--cover-still <秒>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/cdp.mjs';
import { serve } from './lib/serve.mjs';

const args = process.argv.slice(2);
if (!args[0]) { console.error('用法: node sheet.mjs <episode_dir|mp4> [--video <mp4>] [--frames 10] [--times 1,2.5,8] [--cols 10] [--tile 216] [--out <jpg>] [--no-label] [--opening-stills] [--opening-times a,b] [--cover-still <秒>]'); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const first = path.resolve(args[0]);
let video, epDir;
if (fs.existsSync(first) && fs.statSync(first).isDirectory()) {
  epDir = first;
  const scene = JSON.parse(fs.readFileSync(path.join(epDir, 'scene.json'), 'utf8'));
  video = path.resolve(opt('--video', path.join(epDir, 'out', (scene.id || 'episode') + '.mp4')));
} else {
  video = path.resolve(opt('--video', first));
  epDir = path.dirname(video);
}
if (!fs.existsSync(video)) { console.error('找不到成片：' + video); process.exit(2); }
const out = path.resolve(opt('--out', path.join(path.dirname(video), 'contact.jpg')));
const n = Math.max(1, Number(opt('--frames', 10)));
const times = opt('--times', '') ? opt('--times', '').split(',').map(Number) : null;
const cols = Number(opt('--cols', times ? times.length : n));
const tile = Number(opt('--tile', 216));

const srv = await serve({ engineDir: path.dirname(fileURLToPath(import.meta.url)), epDir, outDir: path.dirname(video) });
const b = await launch({ width: 1280, height: 720 });
let code = 0;
try {
  await b.goto('http://127.0.0.1:' + srv.port + '/engine/sheet.html');
  const url = '/out/' + encodeURIComponent(path.basename(video));
  const r = await b.evaluate('window.contactSheet(' + JSON.stringify(url) + ',' + JSON.stringify(times) + ',' + JSON.stringify({ n, cols, tileW: tile, label: !args.includes('--no-label') }) + ')', true);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(r.dataUrl.slice(r.dataUrl.indexOf(',') + 1), 'base64'));
  console.log('成片', video);
  console.log('联系表', out, r.cols + 'x' + r.rows + ' 格', r.width + 'x' + r.height, '单格', r.tileW + 'x' + r.tileH);
  console.log('抽帧时间点', r.times.join(' / ') + ' s');
  const openingTimes = opt('--opening-times', '') ? opt('--opening-times', '').split(',').map(Number) : times?.slice(0, 2);
  if (args.includes('--opening-stills') && openingTimes?.length >= 2) {
    for (const [i, name] of ['opening-frame.png', 'opening-approach.png'].entries()) {
      const still = await b.evaluate('window.contactSheet(' + JSON.stringify(url) + ',' +
        JSON.stringify([openingTimes[i]]) + ',' + JSON.stringify({ cols: 1, tileW: r.videoWidth, label: false, png: true }) + ')', true);
      fs.writeFileSync(path.join(path.dirname(out), name), Buffer.from(still.dataUrl.split(',')[1], 'base64'));
    }
  }
  if (opt('--cover-still', '') !== '') {
    const still = await b.evaluate('window.contactSheet(' + JSON.stringify(url) + ',' +
      JSON.stringify([Number(opt('--cover-still', ''))]) + ',' + JSON.stringify({ cols: 1, tileW: r.videoWidth, label: false, png: true }) + ')', true);
    fs.writeFileSync(path.join(path.dirname(out), 'cover.png'), Buffer.from(still.dataUrl.split(',')[1], 'base64'));
    console.log('封面帧', path.join(path.dirname(out), 'cover.png'));
  }
  if (b.pageErrors.length) console.log('页面错误：', b.pageErrors.slice(0, 5));
} catch (e) {
  console.error('抽帧失败：' + (e && e.message || e));
  code = 1;
} finally {
  await b.close();
  srv.close();
}
process.exitCode = code;
