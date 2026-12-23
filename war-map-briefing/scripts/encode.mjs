#!/usr/bin/env node
// Canvas 原始帧通过本地管道送给 FFmpeg，WebCodecs 提供备用编码路径。
// 用法: node encode.mjs <episode_dir> [--out <mp4>] [--bitrate 8] [--scale 1] [--from <秒>] [--to <秒>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { launch } from './lib/cdp.mjs';
import { findFfmpeg, openFfmpeg } from './lib/ffmpeg.mjs';
import { serve } from './lib/serve.mjs';
import { writeMp4 } from './lib/mp4.mjs';

const args = process.argv.slice(2);
if (!args[0]) { console.error('用法: node encode.mjs <episode_dir> [--out <mp4>] [--bitrate 8] [--scale 1] [--from <秒>] [--to <秒>]'); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const epDir = path.resolve(args[0]);
const scene = JSON.parse(fs.readFileSync(path.join(epDir, 'scene.json'), 'utf8'));
const scale = Number(opt('--scale', 1));
const W = Math.round(scene.w * scale), H = Math.round(scene.h * scale), fps = scene.fps;
const total = Math.round(scene.duration * fps);
const from = Math.max(0, Math.round(Number(opt('--from', 0)) * fps));
const to = Math.min(total, Math.round(Number(opt('--to', scene.duration)) * fps));
const bitrate = Math.round(Number(opt('--bitrate', 8)) * 1e6);
const requested = opt('--encoder', 'auto');
if (!['auto', 'ffmpeg', 'webcodecs'].includes(requested)) throw new Error('--encoder 需为 auto、ffmpeg 或 webcodecs');
if (!Number.isInteger(W) || !Number.isInteger(H) || W < 2 || H < 2 || W % 2 || H % 2 || to <= from) {
  throw new Error('编码需要正偶数输出尺寸和非空帧范围');
}
const ffmpeg = requested === 'webcodecs' ? null : await findFfmpeg();
if (!ffmpeg && requested === 'ffmpeg') throw new Error('没有找到支持 libx264 的 FFmpeg');
const out = path.resolve(opt('--out', path.join(epDir, 'out', (scene.id || 'episode') + '.mp4')));
fs.mkdirSync(path.dirname(out), { recursive: true });
const tmp = out + '.mdat.tmp';
const ffmpegTmp = out + '.' + randomUUID() + '.tmp';
const endpoint = '/frames/' + randomUUID();
let pipe = null;
let accepted = 0;
const frameBytes = W * H * 4;
const receiveFrame = ffmpeg ? { path: endpoint, async write(req, res) {
  if (!pipe || accepted >= to - from || Number(req.headers['content-length']) !== frameBytes) {
    req.resume(); res.writeHead(400).end(); return;
  }
  try {
    const data = Buffer.allocUnsafe(frameBytes);
    let length = 0;
    for await (const chunk of req) {
      if (length + chunk.length > frameBytes) throw new Error('原始帧字节数超限');
      chunk.copy(data, length); length += chunk.length;
    }
    if (length !== frameBytes) throw new Error('原始帧字节数不足');
    await new Promise((resolve, reject) => pipe.child.stdin.write(data, (error) => error ? reject(error) : resolve()));
    accepted++;
    res.writeHead(204).end();
  } catch {
    res.writeHead(502).end();
  }
} } : undefined;

const srv = await serve({ engineDir: path.dirname(fileURLToPath(import.meta.url)), epDir, receiveFrame });
const b = await launch({ width: W, height: H });
const t0 = Date.now();
let fd = null;
function progress(done, n) {
  if (done % 60 === 0 || done === n) {
    const el = (Date.now() - t0) / 1000;
    console.log('已编码 ' + done + '/' + n + ' 帧，' + (done / el * 60).toFixed(0) + ' 帧/分钟');
  }
}

async function encodeViaFfmpeg() {
  pipe = openFfmpeg(ffmpeg, { width: W, height: H, fps, bitrate, out: ffmpegTmp });
  console.log('编码器 FFmpeg/libx264', W + 'x' + H, 'fps', fps, ffmpeg);
  try {
    for (let f = from; f < to; f++) {
      await b.evaluate(`window.sendFrame(${f},${JSON.stringify(endpoint)})`, true);
      progress(f - from + 1, to - from);
    }
    pipe.child.stdin.end();
    const result = await pipe.done;
    if (result.code !== 0 || accepted !== to - from) throw new Error(result.details || 'FFmpeg 未完整编码所有帧');
    fs.renameSync(ffmpegTmp, out);
    return true;
  } catch (error) {
    pipe.child.kill();
    const result = await pipe.done;
    if (requested === 'ffmpeg') throw new Error(result.details || error.message);
    console.warn('FFmpeg 编码失败，切换 WebCodecs：' + (result.details || error.message));
    return false;
  } finally {
    pipe = null;
  }
}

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
  for (const warning of await b.evaluate('window.layoutWarnings')) console.warn('布局提示：' + warning);
  if (ffmpeg && await encodeViaFfmpeg()) {
    console.log('成片', out, (fs.statSync(out).size / 1e6).toFixed(1) + ' MB', ((to - from) / fps).toFixed(2) + 's');
  } else {
  const sup = await b.evaluate('window.encoderSetup(' + bitrate + ')', true);
  if (!sup.ok) throw Object.assign(new Error('无法使用 WebCodecs H.264：' + sup.reason + '。改用 render.mjs 出 JPEG 序列，再用 ffmpeg 编码'), { code: 3 });
  console.log('编码器', sup.codec, sup.hardwareAcceleration, W + 'x' + H, 'fps', fps, '目标码率', (bitrate / 1e6).toFixed(0) + ' Mbps', '浏览器', b.exe);

  fd = fs.openSync(tmp, 'w');
  const samples = [];
  let avcC = null, colorSpace = null, lastTs = -1;
  const take = (r) => {
    if (r.err) throw new Error('编码器报错：' + r.err);
    if (r.avcC && !avcC) avcC = Buffer.from(r.avcC, 'base64');
    if (r.colorSpace && !colorSpace) colorSpace = r.colorSpace;
    for (const c of r.chunks) {
      if (c.ts <= lastTs) throw new Error('编码器输出了乱序帧（B 帧），内置封装不支持');
      lastTs = c.ts;
      const buf = Buffer.from(c.b64, 'base64');
      fs.writeSync(fd, buf);
      samples.push({ size: buf.length, key: c.key });
    }
  };
  for (let f = from; f < to; f++) {
    await b.evaluate('window.encoderFrame(' + f + ',' + from + ')', true);
    take(await b.evaluate('window.encoderTake()'));
    progress(f - from + 1, to - from);
  }
  take(await b.evaluate('window.encoderFinish()', true));
  fs.closeSync(fd); fd = null;
  if (!avcC) throw new Error('编码器没有给出 avcC 配置');
  if (samples.length !== to - from) throw new Error('帧数不符：编码 ' + samples.length + '，期望 ' + (to - from));
  if (b.pageErrors.length) console.log('页面错误：', b.pageErrors.slice(0, 5));
  writeMp4({ out, tmp, width: W, height: H, fps, avcC, samples, colorSpace });
  const bytes = fs.statSync(out).size, secs = samples.length / fps;
  console.log('成片', out, (bytes / 1e6).toFixed(1) + ' MB', secs.toFixed(2) + 's', '实际码率', (bytes * 8 / secs / 1e6).toFixed(1) + ' Mbps', '用时', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  }
} catch (e) {
  console.error('编码失败：' + (e && e.message || e));
  process.exitCode = e && e.code === 3 ? 3 : 1;
} finally {
  if (fd !== null) try { fs.closeSync(fd); } catch { /* 已关闭 */ }
  await b.close();
  srv.close();
  fs.rmSync(tmp, { force: true });
  fs.rmSync(ffmpegTmp, { force: true });
}
