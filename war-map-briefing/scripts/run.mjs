#!/usr/bin/env node
// 一条命令出片：环境自检 → 地理预处理（缺 geo.json 时）→ 场景自检 → WebCodecs 编码 → 成片自检
// 用法: node run.mjs <episode_dir> [--bitrate 8] [--scale 1] [--force-geo] [--preview] [--skip-verify] [--skip-sheet]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
if (!args[0] || !fs.existsSync(path.join(path.resolve(args[0]), 'scene.json'))) {
  console.error('用法: node run.mjs <episode_dir> [--bitrate 8] [--scale 1] [--force-geo] [--preview] [--skip-verify]');
  process.exit(2);
}
const epDir = path.resolve(args[0]);
const val = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const scale = val('--scale', null);
const preview = args.includes('--preview');
const step = (name, argv) => {
  console.log('\n== ' + name + ' ==');
  const r = spawnSync(process.execPath, [path.join(here, argv[0]), ...argv.slice(1)], { stdio: 'inherit' });
  if (r.status !== 0) { console.error(name + '未通过（退出码 ' + r.status + '），已停止'); process.exit(r.status || 1); }
};
const scene = JSON.parse(fs.readFileSync(path.join(epDir, 'scene.json'), 'utf8'));
step('环境自检', ['doctor.mjs']);
if (args.includes('--force-geo') || !fs.existsSync(path.join(epDir, scene.geo || 'geo/geo.json'))) step('地理预处理', ['prep_geo.mjs', epDir]);
step('场景自检', ['lint_scene.mjs', epDir]);
const chapters = scene.presentation === 'briefing' ? scene.timestamp : [];
const times = chapters.map((chapter) => {
  const cue = (scene.elements || []).find((e) => e.type === 'engagement' && e.t0 >= chapter.t0 && e.t1 <= chapter.t1);
  return chapter.previewAt ?? (cue ? cue.t0 + 0.49 * (cue.t1 - cue.t0) : (chapter.t0 + chapter.t1) / 2);
});
if (preview) {
  const sampleTimes = times.length ? times : [0.15, 0.4, 0.65, 0.9].map((fraction) => scene.duration * fraction);
  const frames = sampleTimes.map((time) => Math.min(Math.round(scene.duration * scene.fps) - 1, Math.round(time * scene.fps)));
  step('章节预览', ['render.mjs', epDir, '--frames', frames.join(','), '--scale', scale || '0.5', '--out', path.join(epDir, 'work', 'preview')]);
  process.exit(0);
}
step('编码出片', ['encode.mjs', epDir, '--bitrate', val('--bitrate', '8'), ...(scale ? ['--scale', scale] : [])]);
if (!args.includes('--skip-verify')) step('成片自检', ['verify.mjs', epDir, ...(scale ? ['--scale', scale] : [])]);
if (!args.includes('--skip-sheet')) {
  console.log('\n== 成片抽帧 ==');
  const r = spawnSync(process.execPath, [path.join(here, 'sheet.mjs'), epDir, ...(times.length ? ['--times', times.join(','), '--cols', '4', '--tile', '270'] : [])], { stdio: 'inherit' });
  if (r.status !== 0) console.error('成片抽帧未通过（退出码 ' + r.status + '）：成片本身不受影响，但终审要看真成片，请单独重跑 sheet.mjs');
}
console.log('\n完成：' + path.join(epDir, 'out', (scene.id || 'episode') + '.mp4'));
