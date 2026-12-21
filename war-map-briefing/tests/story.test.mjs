import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildScene } from '../scripts/compile_story.mjs';

const sample = new URL('../references/pingxingguan/', import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, sample), 'utf8'));
const episode = read('episode.json');
const story = read('story.json');

test('sample compiles to a repeatable 120-second cinematic timeline', () => {
  const scene = buildScene(episode, story);
  assert.deepEqual(scene, buildScene(structuredClone(episode), structuredClone(story)));
  assert.equal(scene.presentation, 'cinematic');
  assert.equal(scene.duration, 120);
  assert.equal(scene.camera[0].t, 0);
  assert.equal(scene.camera.at(-1).t, scene.duration);
  assert.equal(scene.end.t0, 116);
  assert.equal(scene.captions.length, 29);
  assert.ok(scene.captions.every((caption) => caption.t1 - caption.t0 === 4));
});

test('each battle receives a built-in engagement within the chapter', () => {
  const scene = buildScene(episode, story);
  const battles = scene.timestamp.filter((chapter) => chapter.kind === 'battle');
  const engagements = scene.elements.filter((element) => element.type === 'engagement');
  assert.equal(engagements.length, battles.length);
  assert.deepEqual(engagements.map((element) => element.variant), ['front', 'column', 'breach']);
  for (const chapter of battles) {
    assert.ok(engagements.some((element) => element.t0 >= chapter.t0 && element.t1 <= chapter.t1));
  }
});

test('unsupported style overrides cannot override the visual contract', () => {
  const input = structuredClone(story);
  input.chapters[1].motifs[0].width = 900;
  assert.throws(() => buildScene(episode, input));
});

test('a battle without a preset is rejected before rendering', () => {
  const input = structuredClone(story);
  delete input.chapters.find((chapter) => chapter.kind === 'battle').engagement;
  assert.throws(() => buildScene(episode, input));
});

test('an advance without a route and a turning point without map evidence are rejected', () => {
  for (const kind of ['advance', 'turning']) {
    const input = structuredClone(story);
    input.chapters.find((chapter) => chapter.kind === kind).motifs = [];
    assert.throws(() => buildScene(episode, input));
  }
});

test('v2 requires map-layer decisions, joined walls and explicit fire presets', () => {
  const scene = buildScene(episode, story);
  assert.deepEqual(scene.elements.filter((e) => e.type === 'engagement').map((e) => e.fire), ['artillery', 'impact', 'artillery']);
  assert.equal(scene.atlas.gates[0].name, '雁门关');
  assert.throws(() => buildScene({ ...episode, atlas: { ...episode.atlas, railways: [] } }, story), /railways/);
  const noFire = structuredClone(story);
  delete noFire.chapters.find((chapter) => chapter.kind === 'battle').engagement.fire;
  assert.throws(() => buildScene(episode, noFire), /engagement.fire/);
  const badGate = structuredClone(episode);
  badGate.atlas.gates[0].wall = [[112.68, 39.12], [112.70, 39.14]];
  assert.throws(() => buildScene(badGate, story), /城墙折线/);
});

test('v1 remains compatible without the new map layers or fire fields', () => {
  const old = structuredClone(story);
  old.version = 1;
  for (const chapter of old.chapters) if (chapter.engagement) delete chapter.engagement.fire;
  const scene = buildScene({ ...episode, atlas: undefined }, old);
  assert.equal(scene.atlas, undefined);
  assert.equal(scene.duration, 120);
});
