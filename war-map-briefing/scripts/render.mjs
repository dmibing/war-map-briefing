#!/usr/bin/env node
// 逐帧出静帧：起本地静态服务 + 无头浏览器，把 scene.json 渲染成 JPEG 序列（抽帧验收 / 编码兜底用）
// 用法: node render.mjs <episode_dir> [--scene scene.json] [--frames a-b|1,2,3] [--scale 0.5] [--out <dir>] [--quality 0.92]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/cdp.mjs';
import { serve } from './lib/serve.mjs';

const args = process.argv.slice(2);
if (!args[0]) { console.error('用法: node render.mjs <episode_dir> [--frames a-b|1,2,3] [--scale 0.5] [--out <dir>] [--quality 0.92]'); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const epDir = path.resolve(args[0]);
const scale = Number(opt('--scale', 1));
const quality = Number(opt('--quality', 0.92));
const sceneFile = opt('--scene', 'scene.json');
const scene = JSON.parse(fs.readFileSync(path.join(epDir, sceneFile), 'utf8'));
const W = Math.round(scene.w * scale), H = Math.round(scene.h * scale), fps = scene.fps;
const total = Math.round(scene.duration * fps);
let want = [...Array(total).keys()];
const spec = opt('--frames', '');
if (spec.includes('-')) { const [a, b] = spec.split('-').map(Number); want = want.filter((f) => f >= a && f < b); }
else if (spec) want = spec.split(',').map(Number);
const outDir = path.resolve(opt('--out', path.join(epDir, 'work', 'frames')));
fs.mkdirSync(outDir, { recursive: true });

const srv = await serve({ engineDir: path.dirname(fileURLToPath(import.meta.url)), epDir });
const b = await launch({ width: W, height: H });
const t0 = Date.now();
try {
  await b.goto('http://127.0.0.1:' + srv.port + '/engine/paper.html?scene=/ep/' + encodeURIComponent(sceneFile) + '&w=' + W + '&h=' + H);
  let ready = false;
  for (let i = 0; i < 600 && !ready; i++) {
    const err = await b.evaluate('window.INIT_ERROR || null');
    if (err) throw new Error('引擎初始化失败: ' + err);
    ready = await b.evaluate('window.READY === true');
    if (!ready) await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) throw new Error('引擎未就绪');
  for (const warning of await b.evaluate('window.layoutWarnings')) console.warn('布局提示：' + warning);
  console.log('引擎就绪', W + 'x' + H, 'fps', fps, '浏览器', b.exe);
  let done = 0;
  for (const f of want) {
    await b.evaluate('window.renderFrame(' + f / fps + ')');
    const url = await b.evaluate('window.grab(' + quality + ')');
    fs.writeFileSync(path.join(outDir, 'f' + String(f).padStart(5, '0') + '.jpg'), Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
    done++;
    if (done % 60 === 0 || done === want.length) {
      const el = (Date.now() - t0) / 1000;
      console.log('已渲染 ' + done + '/' + want.length + ' 帧，' + (done / el * 60).toFixed(0) + ' 帧/分钟');
    }
  }
  if (b.pageErrors.length) console.log('页面错误：', b.pageErrors.slice(0, 5));
} finally {
  await b.close();
  srv.close();
}
console.log('输出目录', outDir, '帧数', want.length, '用时', ((Date.now() - t0) / 1000).toFixed(1) + 's');
