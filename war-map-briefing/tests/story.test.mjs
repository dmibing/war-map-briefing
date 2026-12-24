import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildScene } from '../scripts/compile_story.mjs';

const sample = new URL('../references/pingxingguan/', import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, sample), 'utf8'));
const episode = read('episode.json');
const story = read('story.json');

test('sample compiles to a repeatable 123-second cinematic timeline with a 3-second cover', () => {
  const scene = buildScene(episode, story);
  assert.deepEqual(scene, buildScene(structuredClone(episode), structuredClone(story)));
  assert.equal(scene.presentation, 'cinematic');
  assert.equal(scene.hudTopInset, 120);
  assert.equal(scene.cover.t0, 0);
  assert.equal(scene.cover.t1, 3);
  assert.equal(scene.cover.title, story.title);
  assert.equal(scene.cover.watermark, story.watermark);
  assert.equal(scene.duration, 123);
  assert.equal(scene.camera[0].t, 0);
  assert.equal(scene.camera.at(-1).t, scene.duration);
  assert.equal(scene.end.t0, 119);
  assert.equal(scene.timestamp[0].t0, 3);
  assert.equal(scene.captions.length, 29);
  assert.ok(scene.captions.every((caption) => caption.t1 - caption.t0 === 4));
  assert.ok(scene.captions.every((caption) => caption.t0 >= scene.cover.t1));
});

test('campaigns must reach 120 seconds including the cover and closing', () => {
  const input = structuredClone(story);
  const opening = input.chapters[0];
  opening.captions.pop();
  opening.command[0].beat = 2;
  opening.control[1].beat = 2;
  assert.throws(() => buildScene(episode, input), /成片时长为 119 秒，至少需要 120 秒/);
  assert.equal(buildScene(episode, { ...input, cover: { duration: 4 } }).duration, 120);
  assert.equal(buildScene(episode, { ...input, scope: 'action' }).duration, 119);
});

test('cover copy and duration can be configured but stay bounded', () => {
  const input = { ...story, cover: { subtitle: '晋北 · 1937', date: '1937年9月', duration: 4 } };
  const scene = buildScene(episode, input);
  assert.equal(scene.cover.t1, 4);
  assert.equal(scene.cover.subtitle, '晋北 · 1937');
  assert.equal(scene.cover.date, '1937年9月');
  assert.equal(scene.timestamp[0].t0, 4);
  assert.throws(() => buildScene(episode, { ...story, cover: { duration: 1 } }), /duration/);
  assert.throws(() => buildScene(episode, { ...story, cover: { style: 'youtube' } }), /不是输入字段/);
});

test('a city can use different styles across episodes without altering the place name', () => {
  const input = structuredClone(episode);
  const city = input.places.find((place) => place.cls === 'city');
  assert.equal(buildScene(input, story).cityStyles[city.name], undefined);
  city.cityStyle = 'walled';
  assert.equal(buildScene(input, story).cityStyles[city.name], 'walled');
  city.cityStyle = 'open';
  assert.equal(buildScene(input, story).cityStyles[city.name], 'open');
  city.cls = 'town';
  assert.throws(() => buildScene(input, story), /cityStyle/);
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

test('battle units and sourced front lines resolve places and request a closer shot', () => {
  const input = structuredClone(story);
  const battle = input.chapters.find((chapter) => chapter.kind === 'battle');
  const at = battle.engagement.at ?? battle.focus;
  battle.engagement.units = [
    { faction: 'red', at, label: '第343旅', flag: 'flags/formation.png' },
    { faction: 'blue', at, label: '第5师团' },
  ];
  battle.engagement.frontLines = [{ faction: 'red', path: [at, [114.15, 39.28]] }];
  const scene = buildScene(episode, input);
  const cue = scene.elements.find((element) => element.type === 'engagement');
  assert.deepEqual(cue.units[0].at, cue.at);
  assert.equal(cue.units[0].flag, 'flags/formation.png');
  assert.equal(cue.units[1].flag, undefined);
  assert.deepEqual(cue.frontLines[0].path, [cue.at, [114.15, 39.28]]);
  assert.ok(scene.camera.some((key) => key.t > cue.t0 && key.t < cue.t1 && key.zoom > battle.zoom));
  battle.engagement.units[0].flag = '../formation.png';
  assert.throws(() => buildScene(episode, input), /units\[0\]\.flag/);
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
    delete chapter.airSupport;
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
    delete chapter.airSupport;
    delete chapter.control;
    for (const command of chapter.command ?? []) {
      chapter.motifs.push({ type: 'card', title: command.leader, lines: [command.formation], at: command.at, faction: command.faction });
    }
    delete chapter.command;
    delete chapter.cooperation;
  }
  const scene = buildScene({ ...episode, atlas: undefined }, old);
  assert.equal(scene.atlas, undefined);
  assert.equal(scene.cover.t1, 3);
  assert.equal(scene.duration, 123);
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

test('v2 compiles air support and requires a matching preset for explicit narration', () => {
  const scene = buildScene(episode, story);
  assert.deepEqual(scene.elements.filter((e) => e.type === 'airSupport').map((e) => [e.variant, e.faction]), [['support', 'blue']]);
  const missingAir = structuredClone(story);
  delete missingAir.chapters.find((c) => c.airSupport).airSupport;
  assert.throws(() => buildScene(episode, missingAir), /airSupport/);
  const missingArtillery = structuredClone(story);
  missingArtillery.chapters.find((c) => c.title === '团城口正面争夺').engagement.fire = 'impact';
  assert.throws(() => buildScene(episode, missingArtillery), /engagement.fire: artillery/);
});

test('larger battle presets, scales and barrage fire compile for campaign openings', () => {
  for (const [variant, scale, fire] of [['assault', 'grand', 'barrage'], ['pincer', 'grand', 'artillery'], ['breakout', 'skirmish', 'barrage']]) {
    const input = structuredClone(story);
    const engagement = input.chapters.find((chapter) => chapter.engagement).engagement;
    engagement.variant = variant;
    engagement.scale = scale;
    engagement.fire = fire;
    const scene = buildScene(episode, input);
    const cue = scene.elements.find((element) => element.type === 'engagement' && element.variant === variant);
    assert.equal(cue.scale, scale);
    assert.equal(cue.fire, fire);
  }
  const input = structuredClone(story);
  input.chapters.find((chapter) => chapter.engagement).engagement.variant = 'straight-single-line';
  assert.throws(() => buildScene(episode, input), /variant/);
  Object.assign(input.chapters.find((chapter) => chapter.engagement).engagement, { variant: 'front', fire: 'impact', scale: 'huge' });
  assert.throws(() => buildScene(episode, input), /scale/);
});

test('gate profiles are reusable independently of the gate name', () => {
  // Only a synthetic compiler fixture. It does not claim these coordinates belong to Shanhaiguan.
  const fixture = structuredClone(episode);
  fixture.atlas.gates[0] = { ...fixture.atlas.gates[0], name: '山海关', form: 'fortress' };
  const scene = buildScene(fixture, story);
  assert.equal(scene.atlas.gates[0].name, '山海关');
  assert.equal(scene.atlas.gates[0].form, 'fortress');
});

test('campaign control areas are required for both factions and must be polygons', () => {
  const scene = buildScene(episode, story);
  assert.deepEqual([...new Set(scene.elements.filter((e) => e.type === 'controlZone').map((e) => e.faction))].sort(), ['blue', 'red']);
  const single = structuredClone(story);
  for (const chapter of single.chapters) chapter.control = (chapter.control ?? []).filter((zone) => zone.faction === 'red');
  assert.throws(() => buildScene(episode, single), /双方据史料标示的控制区/);
  const line = structuredClone(story);
  line.chapters[0].control[0].path = [[113.1, 39.8], [113.2, 39.8], [113.3, 39.8]];
  assert.throws(() => buildScene(episode, line), /轮廓面积/);
});

test('China theater maps require a full-screen regional camera and separate labels', () => {
  const regional = structuredClone(episode);
  regional.mapRegion = 'china';
  assert.throws(() => buildScene(regional, story), /regionalOpening/);
  regional.regionalOpening = {
    center: [113.92, 39.32],
    zoom: 9.5,
    labels: ['平型关', '灵丘', '茹越口'],
    water: 'geo/region.json',
  };
  const input = structuredClone(story);
  for (const chapter of input.chapters) {
    for (const zone of chapter.control ?? []) zone.status = 'held';
  }
  const scene = buildScene(regional, input);
  assert.deepEqual(scene.camera.slice(0, 4).map((frame) => frame.t), [0, 3, 4.5, 10]);
  assert.deepEqual(scene.camera[0].center, regional.regionalOpening.center);
  assert.equal(scene.regionalOpening.hold, 4.5);
  assert.equal(scene.regionalOpening.end, 10);
  const zone = input.chapters.find((chapter) => chapter.control?.length).control[0];
  zone.status = 'occupied';
  assert.throws(() => buildScene(regional, input), /占领态势/);
  zone.status = 'held';
  regional.places.find((place) => place.name === '灵丘').at = [113.92315, 39.32105];
  assert.throws(() => buildScene(regional, input), /重叠/);
});

test('army identity sets color independently of the faction slot', () => {
  const input = { ...story, legend: { red: '国民党军', blue: '日军' } };
  assert.deepEqual(buildScene(episode, input).factionColors, { red: '#215EAA', blue: '#232426' });
  input.legend.red = '红军';
  assert.equal(buildScene(episode, input).factionColors.red, '#A52833');
  input.legend.red = '解放军';
  assert.equal(buildScene(episode, input).factionColors.red, '#A52833');
  input.armies = { red: 'japanese' };
  assert.throws(() => buildScene(episode, input), /冲突/);
});

test('enemy cooperation cards use enemy deployment wording', () => {
  const scene = buildScene(episode, story);
  const cards = scene.elements.filter((element) => element.type === 'card' && element.operation === 'cooperation');
  assert.equal(cards.find((card) => card.faction === 'blue').title, '敌军部署');
  assert.equal(cards.find((card) => card.faction === 'red').title, '作战协同');
  const flipped = buildScene(episode, { ...story, enemy: 'red' });
  const flippedCards = flipped.elements.filter((element) => element.type === 'card' && element.operation === 'cooperation');
  assert.equal(flippedCards.find((card) => card.faction === 'red').title, '敌军部署');
  assert.equal(flippedCards.find((card) => card.faction === 'blue').title, '作战协同');
});

test('command cards show only commander name, formation and role', () => {
  const scene = buildScene(episode, story);
  const top = scene.elements.find((element) => element.type === 'card' && element.operation === 'command' && element.faction === 'red');
  assert.deepEqual(top.lines, ['国民政府第二战区', '司令长官，统筹晋北防御']);
  assert.equal(top.school, undefined);
  assert.equal(top.courtesy, undefined);
  const extra = structuredClone(story);
  extra.chapters[0].command[0].school = '日本陆军士官学校';
  assert.throws(() => buildScene(episode, extra), /school/);
});

test('top commander cards must clearly state main-command status', () => {
  const subordinate = structuredClone(story);
  subordinate.chapters[0].command[0].role = '常委，参与军事指挥';
  assert.throws(() => buildScene(episode, subordinate), /最高主官/);
  const vague = structuredClone(story);
  vague.chapters[0].command[0].role = '政治局常委';
  assert.throws(() => buildScene(episode, vague), /主官身份/);
});

test('battle results require outcome and both sides of losses', () => {
  const noResult = structuredClone(story);
  delete noResult.chapters.find((chapter) => chapter.engagement).engagement.result;
  assert.throws(() => buildScene(episode, noResult), /result/);
  const noLosses = structuredClone(story);
  delete noLosses.chapters.find((chapter) => chapter.engagement).engagement.losses.blue;
  assert.throws(() => buildScene(episode, noLosses), /losses/);
  const scene = buildScene(episode, story);
  assert.equal(scene.elements.filter((element) => element.operation === 'result').length, 3);
});

test('campaign openings require deployment markers for both sides', () => {
  const noUnits = structuredClone(story);
  noUnits.chapters[0].motifs = noUnits.chapters[0].motifs.filter((motif) => motif.type !== 'unit');
  assert.throws(() => buildScene(episode, noUnits), /unit 兵力部署/);
  const oneSide = structuredClone(story);
  oneSide.chapters[0].motifs = oneSide.chapters[0].motifs.filter((motif) => motif.type !== 'unit' || motif.faction !== 'blue');
  assert.throws(() => buildScene(episode, oneSide), /unit 兵力部署/);
});

test('arrow arrivals leave persistent position flags', () => {
  const scene = buildScene(episode, story);
  const flags = scene.elements.filter((element) => element.type === 'flag');
  assert.ok(flags.length > 0);
  assert.ok(flags.every((flag) => flag.t1 > flag.t0));
  assert.ok(Math.max(...flags.map((flag) => flag.t1 - flag.t0)) > 5);
});

test('force strength appears in the header legend', () => {
  const scene = buildScene(episode, { ...story, strength: { red: '约3.5万人', blue: '约40万人' } });
  assert.equal(scene.legend.items[0].strength, '约3.5万人');
  assert.equal(scene.legend.items[1].strength, '约40万人');
});

test('continuing route segments must connect end to start', () => {
  const input = structuredClone(story);
  const arrows = input.chapters.find((chapter) => chapter.motifs?.filter((motif) => motif.type === 'arrow').length >= 2).motifs.filter((motif) => motif.type === 'arrow');
  arrows[0].route = '两路日军';
  arrows[1].route = '两路日军';
  assert.throws(() => buildScene(episode, input), /首尾相接/);
});

test('closing casualty data gets a separate card and requires its source note', () => {
  const closing = {
    line: '铭记牺牲，守护和平',
    context: '向守土者致敬',
    stats: [{ label: '中方', value: '约一千人' }, { label: '日军', value: '约三百人' }],
    statsNote: '示例数值，仅用于测试',
  };
  const input = { ...story, closing };
  const scene = buildScene(episode, input);
  assert.equal(scene.end.t0, 119);
  assert.equal(scene.end.messageAt, 125);
  assert.equal(scene.duration, 131);
  assert.equal(scene.end.context, closing.context);
  delete closing.statsNote;
  assert.throws(() => buildScene(episode, input), /来源口径/);
});

test('an explicit subtitle date outside its chapter is reported', () => {
  const input = structuredClone(story);
  const chapter = input.chapters[0];
  chapter.date = '1937年9月14日—16日';
  chapter.captions[0] = ['15日进入战区', '21日转入下一阶段'];
  const scene = buildScene(episode, input);
  assert.ok(scene.warnings.some((warning) => warning.includes('21日')));
  assert.ok(scene.warnings.every((warning) => !warning.includes('15日')));
});

test('two unknown casualty values are folded into one evidence-backed ending', () => {
  const closing = { ...story.closing,
    stats: [{ label: '中方', value: '伤亡未详' }, { label: '日方', value: '待考' }],
    statsNote: '双方暂无可核对的同口径数据',
  };
  const scene = buildScene(episode, { ...story, closing });
  assert.equal(scene.end.summaryOnly, true);
  assert.equal(scene.end.statsNote, closing.statsNote);
  assert.equal(scene.duration - scene.end.t0, 6);
});

test('control areas add a zone entry to the header legend', () => {
  const scene = buildScene(episode, story);
  const zones = scene.elements.filter((element) => element.type === 'controlZone');
  assert.ok(zones.length > 0);
  assert.equal(scene.legend.items.slice(0, 2).filter((item) => item.kind === 'zone').length, 0);
  const zoneItems = scene.legend.items.filter((item) => item.kind === 'zone');
  assert.deepEqual(zoneItems.map((item) => item.faction).sort(), ['blue', 'red']);
  for (const item of zoneItems) assert.match(item.label, /占领区|守备区/);
});

test('siege rings, event tags, timers and troop dots compile from motifs', () => {
  const input = structuredClone(story);
  const chapter = input.chapters.find((entry) => entry.kind === 'battle');
  chapter.motifs.push(
    { type: 'siege', faction: 'red', at: chapter.focus, radiusKm: 6, label: '合围' },
    { type: 'eventTag', at: chapter.focus, text: '攻克义县·10.1', faction: 'red' },
    { type: 'timer', at: chapter.focus, title: '总攻耗时', total: 31 },
    { type: 'dots', faction: 'red', at: chapter.focus, count: 24, spreadKm: 4 },
  );
  const scene = buildScene(episode, input);
  const siege = scene.elements.find((element) => element.type === 'siege');
  assert.equal(siege.faction, 'red');
  assert.equal(siege.radiusKm, 6);
  assert.equal(siege.label, '合围');
  assert.equal(scene.elements.find((element) => element.type === 'eventTag').text, '攻克义县·10.1');
  const timer = scene.elements.find((element) => element.type === 'timer');
  assert.equal(timer.total, 31);
  assert.equal(timer.unit, '小时');
  assert.equal(scene.elements.find((element) => element.type === 'dots').count, 24);
});

test('new motif fields stay bounded and reject style overrides', () => {
  const few = structuredClone(story);
  const battle = few.chapters.find((entry) => entry.kind === 'battle');
  battle.motifs.push({ type: 'dots', faction: 'red', at: battle.focus, count: 2, spreadKm: 4 });
  assert.throws(() => buildScene(episode, few), /count/);
  const styled = structuredClone(story);
  const other = styled.chapters.find((entry) => entry.kind === 'battle');
  other.motifs.push({ type: 'siege', faction: 'red', at: other.focus, radiusKm: 6, color: '#ffffff' });
  assert.throws(() => buildScene(episode, styled), /不是输入字段/);
});

test('a captured place changes hands on its beat', () => {
  const input = structuredClone(story);
  const place = episode.places.find((entry) => entry.cls === 'city');
  input.chapters[0].capture = [{ place: place.name, faction: 'red', beat: 2 }];
  const scene = buildScene(episode, input);
  const capture = scene.elements.find((element) => element.type === 'capture');
  assert.equal(capture.place, place.name);
  assert.equal(capture.faction, 'red');
  assert.ok(capture.t0 >= scene.timestamp[0].t0);
  const bad = structuredClone(story);
  bad.chapters[0].capture = [{ place: '并不存在的地名', faction: 'red' }];
  assert.throws(() => buildScene(episode, bad), /episode\.places/);
});

test('the top progress bar and locator inset are optional and validated', () => {
  const input = structuredClone(story);
  input.progress = { labels: input.chapters.map((chapter) => chapter.title.slice(0, 4)) };
  input.inset = { label: '战区位置' };
  const scene = buildScene(episode, input);
  assert.equal(scene.progress.nodes.length, input.chapters.length);
  assert.equal(scene.progress.nodes[0].t, scene.timestamp[0].t0);
  assert.deepEqual(scene.inset.bbox, episode.areas[0].bbox);
  assert.equal(scene.inset.label, '战区位置');
  const wrong = structuredClone(story);
  wrong.progress = { labels: ['只有一个节点'] };
  assert.throws(() => buildScene(episode, wrong), /一一对应/);
});

test('the closing archive card extends the ending', () => {
  const input = structuredClone(story);
  input.closing = {
    ...input.closing,
    archive: {
      title: '战局量化档案',
      rows: [
        { label: '历时范围', value: '1937年9月24日—25日' },
        { label: '双方兵力', value: '八路军约1.2万人 · 日军约1万人' },
      ],
    },
  };
  const scene = buildScene(episode, input);
  assert.equal(scene.end.archive.rows.length, 2);
  assert.equal(scene.end.archiveEnd, scene.end.t0 + 6);
  assert.equal(scene.duration, 129);
  const bad = structuredClone(story);
  bad.closing = { ...bad.closing, archive: { title: '档案', rows: [{ label: '只有一行', value: '不够' }] } };
  assert.throws(() => buildScene(episode, bad), /2–5 行/);
});
