#!/usr/bin/env node
// 成片自检：浏览器解码 MP4，核对分辨率与时长，并抽帧与引擎同帧逐像素比较（不依赖 ffmpeg）
// 用法: node verify.mjs <episode_dir> [--video <mp4>] [--frames 6] [--threshold 12] [--scale 1] [--from <秒>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/cdp.mjs';
import { serve } from './lib/serve.mjs';

const args = process.argv.slice(2);
if (!args[0]) { console.error('用法: node verify.mjs <episode_dir> [--video <mp4>] [--frames 6] [--threshold 12] [--scale 1] [--from <秒>]'); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const epDir = path.resolve(args[0]);
const scene = JSON.parse(fs.readFileSync(path.join(epDir, 'scene.json'), 'utf8'));
const scale = Number(opt('--scale', 1));
const W = Math.round(scene.w * scale), H = Math.round(scene.h * scale), fps = scene.fps;
const video = path.resolve(opt('--video', path.join(epDir, 'out', (scene.id || 'episode') + '.mp4')));
if (!fs.existsSync(video)) { console.error('找不到成片：' + video); process.exit(2); }
const from = Math.max(0, Math.round(Number(opt('--from', 0)) * fps));
const N = Math.max(2, Number(opt('--frames', 6)));
const threshold = Number(opt('--threshold', 12));

const srv = await serve({ engineDir: path.dirname(fileURLToPath(import.meta.url)), epDir, outDir: path.dirname(video) });
const b = await launch({ width: W, height: H });
let code = 0;
try {
  await b.goto('http://127.0.0.1:' + srv.port + '/engine/paper.html?scene=/ep/scene.json&w=' + W + '&h=' + H);
  let ready = false;
  for (let i = 0; i < 600 && !ready; i++) {
    const err = await b.evaluate('window.INIT_ERROR || null');
    if (err) throw new Error('引擎初始化失败: ' + err);
    ready = await b.evaluate('window.READY === true');
    if (!ready) await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) throw new Error('引擎未就绪');
  const url = '/out/' + encodeURIComponent(path.basename(video));
  const meta = await b.evaluate('window.checkVideo(' + JSON.stringify(url) + ',[' + from + '],' + fps + ',' + from + ')', true);
  const count = Math.round(meta.duration * fps);
  const picks = [...Array(N).keys()].map((k) => Math.round(k * (count - 1) / (N - 1)));
  const r = await b.evaluate('window.checkVideo(' + JSON.stringify(url) + ',' + JSON.stringify(picks.map((i) => i + from)) + ',' + fps + ',' + from + ')', true);
  const problems = [];
  if (r.width !== W || r.height !== H) problems.push('分辨率 ' + r.width + 'x' + r.height + ' ≠ ' + W + 'x' + H);
  if (Math.abs(r.duration - count / fps) > 0.05) problems.push('时长 ' + r.duration.toFixed(3) + 's 与帧数 ' + count + ' 不符');
  const worst = Math.max(...r.frames.map((f) => f.diff));
  if (worst > threshold) problems.push('最大帧差 ' + worst + ' 超过阈值 ' + threshold);
  const report = { video, bytes: fs.statSync(video).size, width: r.width, height: r.height, fps, duration: r.duration, frames: count, threshold, diffs: r.frames, ok: !problems.length, problems };
  fs.writeFileSync(path.join(path.dirname(video), 'verify.json'), JSON.stringify(report, null, 2));
  console.log('成片', video);
  console.log('分辨率', r.width + 'x' + r.height, '时长', r.duration.toFixed(2) + 's', '帧数', count, '大小', (report.bytes / 1e6).toFixed(1) + ' MB');
  for (const f of r.frames) console.log('  第 ' + f.frame + ' 帧（' + (f.frame / fps).toFixed(2) + 's）平均差 ' + f.diff);
  if (problems.length) { console.log('自检未通过：' + problems.join('；')); code = 1; } else console.log('自检通过（阈值 ' + threshold + '）');
} catch (e) {
  console.error('自检失败：' + (e && e.message || e));
  code = 1;
} finally {
  await b.close();
  srv.close();
}
process.exitCode = code;
