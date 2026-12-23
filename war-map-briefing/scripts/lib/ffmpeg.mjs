import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';

const BUNDLED_WINDOWS_SHA256 = '070be6f5202e71a5e0bec88312230eebf2708f9b9ee3694596babf20902dddd2';

async function unpackBundledWindows() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return null;
  const archive = fileURLToPath(new URL('../vendor/ffmpeg/ffmpeg-win64.exe.gz', import.meta.url));
  if (!fs.existsSync(archive)) return null;
  const target = fileURLToPath(new URL('../bin/ffmpeg-8.1.2-win64.exe', import.meta.url));
  if (fs.existsSync(target)) return target;
  const temp = target + '.' + randomUUID() + '.tmp';
  const hash = createHash('sha256');
  const unzip = createGunzip();
  unzip.on('data', (chunk) => hash.update(chunk));
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    await pipeline(fs.createReadStream(archive), unzip, fs.createWriteStream(temp, { flags: 'wx' }));
    if (hash.digest('hex') !== BUNDLED_WINDOWS_SHA256) throw new Error('FFmpeg 文件校验失败');
    try { fs.renameSync(temp, target); }
    catch (error) { if (!fs.existsSync(target)) throw error; }
    return target;
  } catch (error) {
    console.warn('无法准备技能随附的 FFmpeg：' + error.message);
    return null;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export async function findFfmpeg() {
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const bundled = fileURLToPath(new URL('../bin/' + name, import.meta.url));
  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
    .map((entry) => path.join(entry.replace(/^"|"$/g, ''), name));
  for (const executable of new Set([await unpackBundledWindows(), bundled, process.env.FFMPEG, ...pathEntries].filter(Boolean))) {
    if (!fs.existsSync(executable)) continue;
    const result = spawnSync(executable, ['-hide_banner', '-encoders'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    if (result.status === 0 && /\blibx264\b/.test(result.stdout)) return executable;
  }
  return null;
}

export function openFfmpeg(executable, { width, height, fps, bitrate, out }) {
  const child = spawn(executable, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${width}x${height}`, '-framerate', String(fps), '-i', 'pipe:0',
    '-an', '-c:v', 'libx264', '-preset', 'fast', '-b:v', String(bitrate), '-pix_fmt', 'yuv420p',
    '-vf', 'scale=out_color_matrix=bt709', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-movflags', '+faststart', '-f', 'mp4', out], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  let details = '';
  child.stderr.on('data', (data) => { details = (details + data).slice(-4000); });
  child.stdin.on('error', () => {});
  const done = new Promise((resolve) => {
    child.once('error', (error) => resolve({ code: null, details: error.message }));
    child.once('close', (code) => resolve({ code, details }));
  });
  return { child, done };
}
