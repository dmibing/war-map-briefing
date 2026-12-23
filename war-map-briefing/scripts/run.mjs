#!/usr/bin/env node
// 一条命令出片：编译 story.json（如有）→ 地理预处理 → 场景自检 → 编码与成片自检
// 用法: node run.mjs <episode_dir> [--bitrate 8] [--scale 1] [--force-geo] [--preview] [--skip-verify] [--skip-sheet]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectNarratedRoutes } from './lib/narration-routes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const epDir = path.resolve(args[0] || '');
const storyPath = path.join(epDir, 'story.json');
const scenePath = path.join(epDir, 'scene.json');
const hasStory = fs.existsSync(storyPath);
if (!args[0] || args[0].startsWith('--') || !(hasStory || fs.existsSync(scenePath))) {
  console.error('用法: node run.mjs <含 story.json 或 scene.json 的单集目录> [--bitrate 8] [--scale 1] [--force-geo] [--preview] [--skip-verify] [--skip-sheet]');
  process.exit(2);
}
const val = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const scale = val('--scale', null);
const encoder = val('--encoder', 'auto');
const preview = args.includes('--preview');
const step = (name, argv) => {
  console.log('\n== ' + name + ' ==');
  const r = spawnSync(process.execPath, [path.join(here, argv[0]), ...argv.slice(1)], { stdio: 'inherit' });
  if (r.status !== 0) { console.error(name + '未通过（退出码 ' + r.status + '），已停止'); process.exit(r.status || 1); }
};
if (hasStory) step('编译章节', ['compile_story.mjs', epDir]);
const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
step('环境自检', ['doctor.mjs']);
const geoPath = path.join(epDir, scene.geo || 'geo/geo.json');
if (args.includes('--force-geo') || !fs.existsSync(geoPath)) {
  step('地理预处理', ['prep_geo.mjs', epDir]);
} else if (hasStory && scene.atlas?.woods?.length) {
  const geo = JSON.parse(fs.readFileSync(geoPath, 'utf8'));
  if (geo.areas.some((area) => !area.woodSlope || !fs.existsSync(path.join(path.dirname(geoPath), area.woodSlope)))) {
    step('生成林地坡面', ['prep_geo.mjs', epDir, '--woods-masks']);
  }
}
step('场景自检', ['lint_scene.mjs', epDir]);
const cinematic = scene.presentation === 'cinematic';
const chapters = cinematic || scene.presentation === 'briefing' ? scene.timestamp : [];
const routeReadouts = inspectNarratedRoutes(scene).flatMap((check) => {
  const match = check.matches[0];
  return match ? [match.time] : [];
});
const times = chapters.flatMap((chapter) => {
  const cue = (scene.elements || []).find((e) => e.type === 'engagement' && e.t0 >= chapter.t0 && e.t1 <= chapter.t1);
  const previewAt = chapter.previewAt ?? (cue ? cue.t0 + 0.49 * (cue.t1 - cue.t0) : (chapter.t0 + chapter.t1) / 2);
  const battleTimes = cue ? [0.18, 0.44, 0.62, 0.76].map((phase) => cue.t0 + phase * (cue.t1 - cue.t0)) : [];
  const result = (scene.elements || []).find((e) => e.type === 'card' && e.operation === 'result' && e.t0 >= chapter.t0 && e.t1 <= chapter.t1);
  const resultAt = result ? result.t0 + 0.55 * (result.t1 - result.t0) : null;
  const routes = routeReadouts.filter((time) => time >= chapter.t0 && time < chapter.t1);
  return [...new Set([previewAt, ...battleTimes, ...routes, ...(chapter.overviewAt === undefined ? [] : [chapter.overviewAt]), ...(resultAt === null ? [] : [resultAt])])].sort((a, b) => a - b);
});
if (scene.end?.messageAt !== undefined) times.splice(times.length - 1, 0, scene.end.t0 + 2.5);
const bodyStart = scene.cover ? scene.cover.t1 : 0;
if (scene.regionalOpening) times.unshift(bodyStart, (scene.regionalOpening.hold + scene.regionalOpening.end) / 2);
if (scene.cover) times.unshift(0, (scene.cover.t0 + scene.cover.t1) / 2);
if (preview) {
  const sampleTimes = times.length ? times : [0.15, 0.4, 0.65, 0.9].map((fraction) => scene.duration * fraction);
  const frames = sampleTimes.map((time) => Math.min(Math.round(scene.duration * scene.fps) - 1, Math.round(time * scene.fps)));
  step('章节预览', ['render.mjs', epDir, '--frames', frames.join(','), '--scale', scale || '0.5', '--out', path.join(epDir, 'work', 'preview')]);
  process.exit(0);
}
step('编码出片', ['encode.mjs', epDir, '--encoder', encoder, '--bitrate', val('--bitrate', '8'), ...(scale ? ['--scale', scale] : [])]);
if (!args.includes('--skip-verify')) step('成片自检', ['verify.mjs', epDir, ...(scale ? ['--scale', scale] : [])]);
if (!args.includes('--skip-sheet')) {
  console.log('\n== 成片抽帧 ==');
  const cols = cinematic && times.length <= 9 ? '3' : '4';
  const sampling = times.length ? [
    '--times', times.join(','), '--cols', cols, '--tile', scene.regionalOpening ? '405' : '270',
    ...(scene.regionalOpening ? ['--opening-stills', '--opening-times', [bodyStart, (scene.regionalOpening.hold + scene.regionalOpening.end) / 2].join(',')] : []),
    ...(scene.cover ? ['--cover-still', String((scene.cover.t0 + scene.cover.t1) / 2)] : []),
  ] : [];
  const r = spawnSync(process.execPath, [path.join(here, 'sheet.mjs'), epDir, ...sampling], { stdio: 'inherit' });
  if (r.status !== 0) console.error('成片抽帧未通过（退出码 ' + r.status + '）：成片本身不受影响，但终审要看真成片，请单独重跑 sheet.mjs');
}
console.log('\n完成：' + path.join(epDir, 'out', (scene.id || 'episode') + '.mp4'));
