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
    const chapter = input.chapters.find((entry) => entry.kind === kind);
    chapter.motifs = [];
    delete chapter.command;
    delete chapter.cooperation;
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
  delete old.scope;
  for (const chapter of old.chapters) {
    if (chapter.engagement) delete chapter.engagement.fire;
    for (const command of chapter.command ?? []) {
      chapter.motifs.push({ type: 'card', title: command.leader, lines: [command.formation], at: command.at, faction: command.faction });
    }
    delete chapter.command;
    delete chapter.cooperation;
  }
  const scene = buildScene({ ...episode, atlas: undefined }, old);
  assert.equal(scene.atlas, undefined);
  assert.equal(scene.duration, 120);
});

test('complete campaigns require both sides in command and cooperation', () => {
  const noCommand = structuredClone(story);
  for (const chapter of noCommand.chapters) chapter.command = (chapter.command ?? []).filter((entry) => entry.faction !== 'blue');
  assert.throws(() => buildScene(episode, noCommand), /双方均有指挥关系卡/);
  const noCooperation = structuredClone(story);
  for (const chapter of noCooperation.chapters) chapter.cooperation = (chapter.cooperation ?? []).filter((entry) => entry.faction !== 'blue');
  assert.throws(() => buildScene(episode, noCooperation), /覆盖双方/);
});

test('campaigns require an actual battle and reject unnamed formations', () => {
  const noBattle = structuredClone(story);
  noBattle.chapters = noBattle.chapters.filter((c) => c.kind !== 'battle');
  assert.throws(() => buildScene(episode, noBattle), /推进、交战和转折/);
  const generic = structuredClone(story);
  generic.chapters.find((c) => c.cooperation).cooperation[0].units[0].formation = '友军';
  assert.throws(() => buildScene(episode, generic), /正式番号/);
});
