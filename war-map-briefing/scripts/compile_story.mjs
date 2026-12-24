#!/usr/bin/env node
// 把事实和地图动作编译成统一的画面规格。无随机输入、网络请求或模型调用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectNarratedRoutes, narratedRouteError } from './lib/narration-routes.mjs';

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
const HUD_TOP_INSET = 120;
const BEAT = 4;
const CLOSING = 4;
const MIN_CAMPAIGN_DURATION = 120;
const CONTACT_DURATION = 5.6;
const CAMERA_SETTLE = 1.12;
const FACTIONS = { red: '#C8102E', blue: '#1E5FD8', dark: '#2B2F36' };
const ARMY_COLORS = { japanese: '#232426', nationalist: '#215EAA', communist: '#A52833' };

function armyFromName(name) {
  if (/日军|日方|日本军|日海军|日陆军|日寇/.test(name)) return 'japanese';
  if (/国民党军|国民革命军|国军|国民政府军/.test(name)) return 'nationalist';
  if (/红军|解放军|八路军|新四军/.test(name)) return 'communist';
  return null;
}
const KINDS = ['overview', 'advance', 'battle', 'turning', 'outcome'];
const ZOOM_DRIFT = { overview: 0.08, advance: 0.1, battle: 0.14, turning: 0.08, outcome: -0.1 };
const MOTIF_FIELDS = {
  arrow: ['faction', 'path', 'intent', 'route'],
  unit: ['faction', 'at', 'path', 'label', 'sub'],
  card: ['faction', 'at', 'title', 'lines'],
  mark: ['at', 'text'],
  pulse: ['at'],
  riverGlow: ['name'],
  siege: ['faction', 'at', 'radiusKm', 'label'],
  eventTag: ['at', 'text', 'faction'],
  timer: ['at', 'title', 'total', 'unit'],
  dots: ['faction', 'at', 'count', 'spreadKm'],
};

const round = (n) => Math.round(n * 1000) / 1000;
const own = (object, key) => Object.hasOwn(object, key);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textUnits = (value) => Array.from(value, (ch) => /^[\x00-\x7f]$/.test(ch) ? (ch === ' ' ? 0.3 : 0.56) : 1).reduce((a, b) => a + b, 0);

function fields(value, location, allowed) {
  if (!isObject(value)) throw new Error(location + ' 需要 JSON 对象');
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(location + '.' + key + ' 不是输入字段。画面样式和绝对时间由编译器设置');
  }
}

function displayText(value, location, width) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n\t]/.test(value)) {
    throw new Error(location + ' 需要单行文字');
  }
  const clean = value.trim();
  if (textUnits(clean) > width) throw new Error(location + ' 太长，请缩到约 ' + width + ' 个汉字以内');
  return clean;
}

function choices(value, location, allowed) {
  if (!allowed.includes(value)) throw new Error(location + ' 需为 ' + allowed.join(' / '));
  return value;
}

function bounded(value, location, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(location + ' 需在 ' + min + '–' + max + ' 之间');
  return value;
}

function chapterBeat(value, location, size) {
  if (!Number.isInteger(value)) throw new Error(location + ' 需要整数字幕序号，从 1 开始');
  return bounded(value, location, 1, size);
}

function mapInput(episode) {
  if (!isObject(episode) || typeof episode.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(episode.id)) {
    throw new Error('episode.json 的 id 需为英文字母、数字、连字符或下划线');
  }
  if ((episode.size !== undefined && (!Array.isArray(episode.size) || episode.size.length !== 2 ||
      episode.size[0] !== WIDTH || episode.size[1] !== HEIGHT)) || (episode.fps !== undefined && episode.fps !== FPS)) {
    throw new Error('story.json 使用固定的 1080×1920、30 fps，episode.json 的 size 和 fps 必须一致');
  }
  const bbox = episode.areas?.[0]?.bbox;
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite) ||
      !(bbox[0] < bbox[2] && bbox[1] < bbox[3])) {
    throw new Error('episode.json 的 areas[0].bbox 需要按西、南、东、北给出有效的底图范围');
  }
  const places = new Map();

  function point(value, location) {
    const at = typeof value === 'string' ? places.get(value) : value;
    if (!Array.isArray(at) || at.length !== 2 || !at.every(Number.isFinite)) {
      throw new Error(location + ' 需为 [经度, 纬度] 或 episode.json 中的唯一地名');
    }
    if (at[0] < bbox[0] || at[0] > bbox[2] || at[1] < bbox[1] || at[1] > bbox[3] ||
        Math.abs(at[0]) > 180 || Math.abs(at[1]) > 85.05) {
      throw new Error(location + ' 的点 ' + at.join(', ') + ' 超出 episode.json 底图范围');
    }
    return [...at];
  }

  if (episode.places !== undefined && !Array.isArray(episode.places)) throw new Error('episode.json 的 places 需要数组');
  for (const [i, place] of (episode.places ?? []).entries()) {
    const where = 'episode.places[' + i + ']';
    if (!isObject(place) || typeof place.name !== 'string' || !place.name.trim()) throw new Error(where + ' 需要地名');
    if (places.has(place.name)) throw new Error(where + ' 的地名「' + place.name + '」重复，无法按名称定位');
    places.set(place.name, point(place.at, where + '.at'));
  }
  return { point, placeNames: [...places.keys()] };
}

function mapPath(value, location, point) {
  if (!Array.isArray(value) || value.length < 2) throw new Error(location + ' 至少需要两个点');
  const points = value.map((at, i) => point(at, location + '[' + i + ']'));
  if (points.every(([x, y]) => x === points[0][0] && y === points[0][1])) throw new Error(location + ' 至少需要两个不同的点');
  return points;
}

const LAYERS = {
  ranges: ['name', 'path'],
  railways: ['name', 'path'],
  gates: ['name', 'at', 'wall', 'form'],
  woods: ['at', 'radiusKm'],
};

function compileAtlas(input, point) {
  fields(input, 'episode.atlas', [...Object.keys(LAYERS), 'omit']);
  const omissions = input.omit ?? {};
  fields(omissions, 'episode.atlas.omit', Object.keys(LAYERS));
  return Object.fromEntries(Object.entries(LAYERS).map(([key, keys]) => {
    const where = 'episode.atlas.' + key;
    const features = input[key];
    const reason = omissions[key];
    if (reason !== undefined) {
      if (typeof reason !== 'string' || reason.trim().length < 6) throw new Error(where + ' 缺席时须写明原因');
      if (features !== undefined) throw new Error(where + ' 不能同时配置图层与省略原因');
      return [key, []];
    }
    if (!Array.isArray(features) || !features.length || features.length > 24) {
      throw new Error(where + ' 必须提供 1–24 项或在 atlas.omit 说明当地为何不适用');
    }
    return [key, features.map((feature, i) => {
      const at = where + '[' + i + ']';
      fields(feature, at, keys);
      if (key === 'woods') {
        return { at: point(feature.at, at + '.at'), radiusKm: bounded(feature.radiusKm, at + '.radiusKm', 0.3, 18) };
      }
      const name = displayText(feature.name, at + '.name', 16);
      if (key === 'gates') {
        const anchor = point(feature.at, at + '.at');
        const wall = mapPath(feature.wall, at + '.wall', point);
        if (!wall.some(([x, y]) => Math.hypot(x - anchor[0], y - anchor[1]) <= 0.004)) {
          throw new Error(at + ' 的城墙折线须经过关楼点位');
        }
        return { name, at: anchor, wall, form: choices(feature.form ?? 'tower', at + '.form', ['tower', 'fortress']) };
      }
      return { name, path: mapPath(feature.path, at + '.path', point) };
    })];
  }));
}

function panelText(value, location, width) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) throw new Error(location + ' 需要 1–2 行文字');
  return value.map((line, i) => displayText(line, location + '[' + i + ']', width));
}

function captionHighlights(lines, placeNames) {
  const words = lines.flatMap((line) => {
    const units = line.match(/第[0-9０-９]+(?:师团|集团军|军|师|旅|团)/gu) ?? [];
    const places = placeNames.filter((name) => line.includes(name));
    return [...units, ...places].sort((a, b) => line.indexOf(a) - line.indexOf(b) || b.length - a.length);
  });
  return [...new Set(words)].slice(0, 2);
}

function compileMotif(input, location, chapter, point) {
  if (!isObject(input) || !own(MOTIF_FIELDS, input.type)) throw new Error(location + '.type 需为 ' + Object.keys(MOTIF_FIELDS).join(' / '));
  const { type } = input;
  fields(input, location, ['type', 'beat', ...MOTIF_FIELDS[type]]);
  const beat = chapterBeat(input.beat ?? 1, location + '.beat', chapter.count);
  const start = chapter.t0 + (beat - 1) * BEAT;
  const t0 = round(start + (beat === 1 ? 1.22 : 0.26));
  const t1 = round(Math.min(chapter.contentEnd - 0.15, start + 3.85));
  const cue = { type, t0, t1 };
  const faction = (allowed = Object.keys(FACTIONS)) => choices(input.faction, location + '.faction', allowed);

  switch (type) {
    case 'arrow': {
      const intent = choices(input.intent ?? 'movement', location + '.intent', ['movement', 'road', 'withdrawal']);
      const path = mapPath(input.path, location + '.path', point);
      const route = input.route === undefined ? undefined : displayText(input.route, location + '.route', 20);
      return {
        ...cue,
        faction: faction(intent === 'road' ? ['dark'] : ['red', 'blue']),
        intent,
        path,
        ...(route ? { route } : {}),
        width: intent === 'road' ? 7 : 13,
        style: intent === 'movement' ? 'solid' : 'dashed',
        arrowhead: intent !== 'road',
        t1: round(Math.min(t1 - 0.05, t0 + 1.55)),
        t2: round(chapter.contentEnd - 0.55),
      };
    }
    case 'unit': {
      const marker = {
        ...cue,
        t1: round(chapter.contentEnd - 0.15),
        faction: faction(['red', 'blue']),
        size: 31,
        label: displayText(input.label, location + '.label', 13),
      };
      if (input.sub !== undefined) marker.sub = displayText(input.sub, location + '.sub', 14);
      if ((input.at === undefined) === (input.path === undefined)) throw new Error(location + ' 需要在 at 或 path 中填写一项');
      if (input.at !== undefined) marker.at = point(input.at, location + '.at');
      else marker.move = { t0, t1: round(Math.min(t1 - 0.15, t0 + 2.35)), path: mapPath(input.path, location + '.path', point) };
      return marker;
    }
    case 'card':
      return { ...cue, faction: faction(), at: point(input.at, location + '.at'), title: displayText(input.title, location + '.title', 13), lines: panelText(input.lines, location + '.lines', 14) };
    case 'mark':
      return { ...cue, at: point(input.at, location + '.at'), text: displayText(input.text, location + '.text', 14), dy: -36, size: 24 };
    case 'pulse':
      return { ...cue, at: point(input.at, location + '.at'), color: '#9D332D' };
    case 'riverGlow':
      return { ...cue, name: displayText(input.name, location + '.name', 18), width: 8 };
    case 'siege': {
      const marker = {
        ...cue,
        t1: round(chapter.contentEnd - 0.15),
        faction: faction(['red', 'blue']),
        at: point(input.at, location + '.at'),
        radiusKm: bounded(input.radiusKm, location + '.radiusKm', 0.4, 60),
      };
      if (input.label !== undefined) marker.label = displayText(input.label, location + '.label', 10);
      return marker;
    }
    case 'eventTag':
      return { ...cue, at: point(input.at, location + '.at'), text: displayText(input.text, location + '.text', 14), faction: faction() };
    case 'timer':
      return {
        ...cue,
        t1: round(chapter.contentEnd - 0.15),
        at: point(input.at, location + '.at'),
        title: displayText(input.title, location + '.title', 12),
        total: bounded(input.total, location + '.total', 1, 999),
        unit: input.unit === undefined ? '小时' : displayText(input.unit, location + '.unit', 4),
      };
    case 'dots': {
      if (!Number.isInteger(input.count)) throw new Error(location + '.count 需要整数');
      return {
        ...cue,
        t1: round(chapter.contentEnd - 0.15),
        faction: faction(['red', 'blue']),
        at: point(input.at, location + '.at'),
        count: bounded(input.count, location + '.count', 3, 60),
        spreadKm: bounded(input.spreadKm, location + '.spreadKm', 0.3, 40),
      };
    }
  }
}

function namedFormation(value, location, width) {
  const name = displayText(value, location, width);
  if (['我军', '守军', '敌军', '友军', '中方', '日方', '日军', '中国军队'].includes(name)) {
    throw new Error(location + ' 需要正式番号或可核实的部队专名');
  }
  return name;
}

function operationalCue(input, location, chapter, point, role) {
  const card = { type: 'card', beat: input?.beat, faction: input?.faction, at: input?.at };
  choices(card.faction, location + '.faction', ['red', 'blue']);
  if (role === 'command') {
    fields(input, location, ['beat', 'faction', 'at', 'leader', 'formation', 'role']);
    const title = displayText(input.leader, location + '.leader', 13);
    const formation = namedFormation(input.formation, location + '.formation', 14);
    const duty = displayText(input.role, location + '.role', 14);
    card.title = title;
    card.lines = [formation, duty];
    const compiled = compileMotif(card, location, chapter, point);
    compiled.operation = role;
    compiled.lines = [formation, duty];
    return compiled;
  }
  fields(input, location, ['beat', 'faction', 'at', 'units']);
  if (!Array.isArray(input.units) || input.units.length !== 2) throw new Error(location + ' 需要两支协同部队');
  card.title = '作战协同';
  card.lines = input.units.map((unit, i) => {
    const where = location + '.units[' + i + ']';
    fields(unit, where, ['formation', 'role']);
    return namedFormation(unit.formation, where + '.formation', 9) + ' · ' + displayText(unit.role, where + '.role', 8);
  });
  if (input.units[0].formation.trim() === input.units[1].formation.trim()) throw new Error(location + ' 两支协同部队应为不同番号');
  return { ...compileMotif(card, location, chapter, point), operation: role };
}

function compileControlZone(input, location, chapter, point) {
  fields(input, location, ['name', 'faction', 'path', 'beat', 'status']);
  const beat = chapterBeat(input.beat ?? 1, location + '.beat', chapter.count);
  const points = mapPath(input.path, location + '.path', point);
  if (points.length > 24 || new Set(points.map((p) => p.join(','))).size < 3) {
    throw new Error(location + ' 的控制区轮廓需要 3–24 个点且至少三个不同的点');
  }
  const [ox, oy] = points[0];
  const area = points.reduce((sum, [x, y], index) => {
    const [px, py] = points[(index + 1) % points.length];
    return sum + (x - ox) * (py - oy) - (px - ox) * (y - oy);
  }, 0);
  if (Math.abs(area) < 1e-7) throw new Error(location + ' 的控制区轮廓面积太小或顶点顺序不正确');
  const name = displayText(input.name, location + '.name', 14);
  const status = choices(input.status ?? (/占领|占据/.test(name) ? 'occupied' : 'held'), location + '.status', ['occupied', 'held']);
  return {
    type: 'controlZone',
    name,
    status,
    faction: choices(input.faction, location + '.faction', ['red', 'blue']),
    path: points,
    t0: round(chapter.t0 + (beat - 1) * BEAT + (beat === 1 ? 1.1 : 0.2)),
    t1: chapter.contentEnd,
  };
}

function compileAirSupport(input, location, chapter, point) {
  fields(input, location, ['variant', 'at', 'beat', 'faction']);
  const beat = chapterBeat(input.beat ?? 1, location + '.beat', chapter.count);
  const t0 = round(chapter.t0 + (beat - 1) * BEAT + (beat === 1 ? 1.25 : 0.26));
  return {
    type: 'airSupport',
    variant: choices(input.variant, location + '.variant', ['flyover', 'support']),
    faction: choices(input.faction, location + '.faction', ['red', 'blue']),
    at: point(input.at ?? chapter.focus, location + '.at'),
    t0, t1: round(Math.min(chapter.contentEnd - 0.1, t0 + 3.7)),
  };
}

function contactCue(input, location, chapter, point, atlas) {
  fields(input, location, ['variant', 'at', 'beat', 'faction', 'scale', 'result', 'losses', 'units', 'frontLines', ...(atlas ? ['fire'] : [])]);
  const fire = atlas ? choices(input.fire, location + '.fire', ['impact', 'artillery', 'barrage']) : undefined;
  const result = displayText(input.result, location + '.result', 24);
  if (!isObject(input.losses)) throw new Error(location + '.losses 需要双方伤亡说明');
  fields(input.losses, location + '.losses', ['red', 'blue']);
  const losses = {
    red: displayText(input.losses.red, location + '.losses.red', 16),
    blue: displayText(input.losses.blue, location + '.losses.blue', 16),
  };
  const beat = chapterBeat(input.beat ?? 2, location + '.beat', chapter.count);
  const desiredStart = chapter.t0 + (beat - 1) * BEAT + 1.4 - CONTACT_DURATION * 0.49;
  const t0 = round(Math.max(chapter.t0 + 1.2, Math.min(chapter.contentEnd - CONTACT_DURATION, desiredStart)));
  const units = input.units ?? [];
  const frontLines = input.frontLines ?? [];
  if (!Array.isArray(units) || units.length > 6) throw new Error(location + '.units 需要至多六支部队');
  if (!Array.isArray(frontLines) || frontLines.length > 2) throw new Error(location + '.frontLines 需要至多两段阵线');
  return {
    type: 'engagement',
    ...(fire ? { fire } : {}),
    variant: choices(input.variant, location + '.variant', ['front', 'column', 'breach', 'assault', 'pincer', 'breakout']),
    scale: choices(input.scale ?? 'battle', location + '.scale', ['skirmish', 'battle', 'grand']),
    faction: choices(input.faction ?? 'blue', location + '.faction', ['red', 'blue']),
    at: input.at === undefined ? [...chapter.focus] : point(input.at, location + '.at'),
    ...(typeof input.at === 'string' ? { place: input.at } : {}),
    t0,
    t1: round(t0 + CONTACT_DURATION),
    units: units.map((unit, i) => {
      const where = `${location}.units[${i}]`;
      fields(unit, where, ['at', 'faction', 'label', 'flag']);
      if (unit.flag !== undefined && unit.flag !== 'red-army-1934' &&
          !(typeof unit.flag === 'string' && /^flags\/[a-z0-9_-]+\.png$/i.test(unit.flag))) {
        throw new Error(where + '.flag 需为 red-army-1934 或单集目录内的 flags/<文件名>.png');
      }
      return {
        at: point(unit.at, where + '.at'),
        faction: choices(unit.faction, where + '.faction', ['red', 'blue']),
        label: namedFormation(unit.label, where + '.label', 10),
        ...(unit.flag === undefined ? {} : { flag: unit.flag }),
      };
    }),
    frontLines: frontLines.map((line, i) => {
      const where = `${location}.frontLines[${i}]`;
      fields(line, where, ['faction', 'path']);
      const positions = mapPath(line.path, where + '.path', point);
      if (positions.length > 12) throw new Error(where + '.path 至多十二个点');
      return { faction: choices(line.faction, where + '.faction', ['red', 'blue']), path: positions };
    }),
    result,
    losses,
  };
}

function dateWarnings(date, lines) {
  const range = /^(?:\d{4}年)?(\d{1,2})月(\d{1,2})[日号](?:\s*(?:至|到|[-—–－~～])\s*(?:(\d{1,2})月)?(\d{1,2})[日号])?$/.exec(date);
  if (!range) return [];
  const firstMonth = Number(range[1]), firstDay = Number(range[2]);
  const lastMonth = Number(range[3] ?? firstMonth), lastDay = Number(range[4] ?? firstDay);
  const first = firstMonth * 32 + firstDay, last = lastMonth * 32 + lastDay;
  const within = (value) => first <= last ? value >= first && value <= last : value >= first || value <= last;
  const out = new Set();
  for (const line of lines) {
    for (const match of line.matchAll(/(?<![\d第])(?:(\d{1,2})月)?(\d{1,2})[日号]/g)) {
      const day = Number(match[2]);
      if (day < 1 || day > 31 || (match[1] === undefined && firstMonth !== lastMonth)) continue;
      if (!within(Number(match[1] ?? firstMonth) * 32 + day)) out.add(match[0]);
    }
  }
  return [...out];
}

function overviewPreview(motifs, focusPulse) {
  const key = motifs.findLast((e) => e.type === 'card' || e.type === 'arrow') ?? motifs.at(-1) ?? focusPulse;
  return round(key.type === 'arrow' ? key.t1 + 0.18 : (key.t0 + key.t1) / 2);
}

function contactPreview(contact, chapterStart) {
  const midpoint = contact.t0 + CONTACT_DURATION * 0.49;
  const beatStart = chapterStart + Math.floor((midpoint - chapterStart) / BEAT) * BEAT;
  // 预览帧避开字幕淡出和下一条字幕淡入，取接触中段仍清晰的画面。
  return round(Math.max(beatStart + 0.45, Math.min(beatStart + BEAT - 0.45, midpoint)));
}

function compileRegionalOpening(episode, point, placeNames) {
  const input = episode.regionalOpening;
  if (input === undefined) {
    if (episode.mapRegion === 'china') throw new Error('中国境内新片必须配置 episode.regionalOpening');
    return null;
  }
  const where = 'episode.regionalOpening';
  fields(input, where, ['center', 'zoom', 'labels', 'water']);
  const center = point(input.center, where + '.center');
  const zoom = bounded(input.zoom, where + '.zoom', 3.2, 16);
  if (!Array.isArray(input.labels) || input.labels.length < 3 || input.labels.length > 8 ||
      new Set(input.labels).size !== input.labels.length || !input.labels.every((name) => placeNames.includes(name))) {
    throw new Error(where + '.labels 需要 3–8 个互不重复的既有地名');
  }
  if (input.water !== 'lower-yangtze' && !/^geo\/[a-zA-Z0-9_-]+\.json$/.test(input.water ?? '')) {
    throw new Error(where + '.water 需为 lower-yangtze 或 geo/ 下的本地 JSON 文件');
  }

  const scale = 256 * 2 ** zoom;
  const mercY = (lat) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
  const boxes = [];
  for (const [i, name] of input.labels.entries()) {
    const [lon, lat] = point(name, where + '.labels');
    const x = WIDTH / 2 + (lon - center[0]) * scale / 360;
    const y = HEIGHT / 2 + (mercY(lat) - mercY(center[1])) * scale;
    const isWater = episode.places.find((place) => place.name === name).cls === 'river';
    const size = i === 0 ? 44 : isWater ? 33 : 28;
    const width = size * textUnits(name);
    const left = isWater ? x - width / 2 : x > WIDTH * 0.77 ? x - 18 - width : x + 18;
    const box = { name, left: Math.min(left, x) - 9, right: Math.max(left + width, x) + 9, top: y - size / 2 - 7, bottom: y + size / 2 + 7 };
    if (box.left < 34 || box.right > WIDTH - 34 || box.top < 368 || box.bottom > 1435) {
      throw new Error('开场地名「' + name + '」超出首屏地图安全范围');
    }
    const conflict = boxes.find((b) => b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top);
    if (conflict) throw new Error('开场地名「' + conflict.name + '」与「' + name + '」重叠，需调整取景或地名布局');
    boxes.push(box);
  }
  return { center, zoom, labels: input.labels, water: input.water, hold: 1.5, end: 7 };
}

export function buildScene(episode, story) {
  const { point, placeNames } = mapInput(episode);
  const cityStyles = Object.fromEntries((episode.places ?? []).flatMap((place, i) => {
    if (place.cityStyle === undefined) return [];
    const where = `episode.places[${i}].cityStyle`;
    if (place.cls !== 'city') throw new Error(where + ' 仅用于 city 地点');
    return [[place.name, choices(place.cityStyle, where, ['walled', 'open'])]];
  }));
  fields(story, 'story', ['version', 'scope', 'title', 'watermark', 'detailZoom', 'legend', 'armies', 'closing', 'chapters', 'cover', 'enemy', 'strength', 'progress', 'inset']);
  const regionalOpening = compileRegionalOpening(episode, point, placeNames);
  const version = choices(story.version ?? 1, 'story.version', [1, 2]);
  const atlas = version === 2 ? compileAtlas(episode.atlas, point) : null;
  const scope = choices(version === 2 ? story.scope : (story.scope ?? 'action'), 'story.scope', ['action', 'campaign']);
  if (scope === 'campaign' && !atlas) throw new Error('完整战役使用 story.version: 2');
  const commandSides = new Set();
  let cooperationChapters = 0;
  let hasOccupiedArea = false;
  let hasControlOverview = false;
  const cooperationSides = new Set();
  const controlSides = new Set();
  const title = displayText(story.title, 'story.title', 15);
  const watermark = displayText(story.watermark ?? '历史地图示意 · 番号与路线为示意', 'story.watermark', 28);
  if (!watermark.includes('示意')) throw new Error('story.watermark 需要带「示意」二字');
  const coverInput = story.cover ?? {};
  fields(coverInput, 'story.cover', ['subtitle', 'date', 'duration']);
  const coverDuration = round(coverInput.duration === undefined ? 3 : bounded(coverInput.duration, 'story.cover.duration', 2, 4));
  const cover = {
    t0: 0, t1: coverDuration, title, watermark,
    ...(coverInput.subtitle === undefined ? {} : { subtitle: displayText(coverInput.subtitle, 'story.cover.subtitle', 22) }),
    ...(coverInput.date === undefined ? {} : { date: displayText(coverInput.date, 'story.cover.date', 16) }),
  };
  // 封面是片头独立段落：正文所有绝对时间整体后移，区域地图开场从封面结束后开始。
  const opening = regionalOpening && {
    ...regionalOpening,
    hold: round(coverDuration + regionalOpening.hold),
    end: round(coverDuration + regionalOpening.end),
  };
  const detailZoom = bounded(story.detailZoom ?? 13, 'story.detailZoom', 3, 18);
  const names = story.legend ?? { red: '红方', blue: '蓝方' };
  fields(names, 'story.legend', ['red', 'blue']);
  const armies = story.armies ?? {};
  fields(armies, 'story.armies', ['red', 'blue']);
  const enemy = choices(story.enemy ?? 'blue', 'story.enemy', ['red', 'blue']);
  const strengthInput = story.strength ?? {};
  fields(strengthInput, 'story.strength', ['red', 'blue']);
  const strength = {};
  for (const faction of ['red', 'blue']) {
    if (strengthInput[faction] !== undefined) strength[faction] = displayText(strengthInput[faction], 'story.strength.' + faction, 11);
  }
  const factionColors = {};
  const legendItems = ['red', 'blue'].map((faction) => {
    const label = displayText(names[faction], 'story.legend.' + faction, 12);
    const inferred = armyFromName(label);
    const army = armies[faction] === undefined ? inferred : choices(armies[faction], 'story.armies.' + faction, Object.keys(ARMY_COLORS));
    if (inferred && inferred !== army) throw new Error('阵营名称「' + label + '」与 story.armies 冲突');
    if (army) factionColors[faction] = ARMY_COLORS[army];
    return { color: factionColors[faction] ?? FACTIONS[faction], faction, label, ...(strength[faction] ? { strength: strength[faction] } : {}) };
  });
  if (legendItems[0].label === legendItems[1].label) throw new Error('story.legend 的两方名称需区分');
  const closing = story.closing ?? {};
  fields(closing, 'story.closing', ['line', 'sub', 'context', 'stats', 'statsNote', 'archive']);
  const closingLine = displayText(closing.line ?? title, 'story.closing.line', 15);
  const closingSub = closing.sub === undefined ? undefined : displayText(closing.sub, 'story.closing.sub', 22);
  const closingContext = closing.context === undefined ? undefined : displayText(closing.context, 'story.closing.context', 22);
  const closingStats = closing.stats ?? [];
  if (!Array.isArray(closingStats) || (closing.stats !== undefined && closingStats.length !== 2)) {
    throw new Error('story.closing.stats 需列出双方各一条伤亡数据');
  }
  const stats = closingStats.map((item, i) => {
    const where = 'story.closing.stats[' + i + ']';
    fields(item, where, ['label', 'value']);
    return { label: displayText(item.label, where + '.label', 12), value: displayText(item.value, where + '.value', 12) };
  });
  if (stats.length && (!closing.statsNote || stats[0].label === stats[1].label)) throw new Error('伤亡卡须标明双方并注明来源口径');
  const statsNote = stats.length ? displayText(closing.statsNote, 'story.closing.statsNote', 30) : undefined;
  const summaryOnly = stats.length === 2 && stats.every(({ value }) => /^(?:伤亡|数字|人数)?(?:不详|未详|待考|不明|未见可靠数据)$/.test(value));
  let archive;
  if (closing.archive !== undefined) {
    fields(closing.archive, 'story.closing.archive', ['title', 'rows']);
    if (!Array.isArray(closing.archive.rows) || closing.archive.rows.length < 2 || closing.archive.rows.length > 5) {
      throw new Error('story.closing.archive.rows 需要 2–5 行');
    }
    archive = {
      title: displayText(closing.archive.title ?? title, 'story.closing.archive.title', 16),
      rows: closing.archive.rows.map((row, i) => {
        const where = 'story.closing.archive.rows[' + i + ']';
        fields(row, where, ['label', 'value']);
        return { label: displayText(row.label, where + '.label', 8), value: displayText(row.value, where + '.value', 22) };
      }),
    };
  }
  const archiveDuration = archive ? 6 : 0;
  const closingDuration = archiveDuration + (summaryOnly ? 6 : stats.length ? 12 : CLOSING);
  if (!Array.isArray(story.chapters) || story.chapters.length < 2) throw new Error('story.chapters 至少需要开场和结局两个章节');

  const camera = [];
  const timestamp = [];
  const captions = [];
  const elements = [];
  const warnings = [];
  let contentEnd = coverDuration;
  let deploymentAt = coverDuration + 1.8;
  for (const [i, input] of story.chapters.entries()) {
    const location = '第 ' + (i + 1) + ' 章';
    fields(input, location, ['title', 'date', 'kind', 'focus', 'zoom', 'captions', 'motifs', 'engagement', 'controlOverview', 'capture', ...(atlas ? ['command', 'cooperation', 'airSupport', 'control'] : [])]);
    const kind = choices(input.kind, location + '.kind', KINDS);
    const last = i === story.chapters.length - 1;
    if (i === 0 && kind !== 'overview') throw new Error('首章 kind 必须为 overview');
    if (last !== (kind === 'outcome')) throw new Error('仅最后一章 kind 使用 outcome');
    const chapterTitle = displayText(input.title, location + '.title', 15);
    const date = displayText(input.date, location + '.date', 13);
    const focus = point(input.focus, location + '.focus');
    const zoom = bounded(input.zoom, location + '.zoom', 3.2, 17.8);
    if (!Array.isArray(input.captions) || input.captions.length < 2 || input.captions.length > 4) {
      throw new Error(location + '.captions 需要 2–4 条字幕，每条 1–2 行');
    }
    const datesOutside = dateWarnings(date, input.captions.flat().filter((line) => typeof line === 'string'));
    if (datesOutside.length) warnings.push(`${location}「${chapterTitle}」的字幕日期 ${datesOutside.join('、')} 超出章节日期「${date}」，请核对分章或明确标注回顾`);
    const t0 = contentEnd;
    const count = input.captions.length;
    contentEnd = t0 + BEAT * count;
    const t1 = contentEnd + (last ? closingDuration : 0);
    const chapter = { t0, contentEnd, count, focus };
    const pulseStart = i === 0 && opening ? Math.min(opening.end, contentEnd - 3.85) : t0;
    const focusPulse = { type: 'pulse', at: [...focus], t0: pulseStart + 1.28, t1: pulseStart + 3.85, color: '#9D332D' };
    const rawMotifs = input.motifs ?? [];
    if (!Array.isArray(rawMotifs)) throw new Error(location + '.motifs 需要数组');
    const motifs = rawMotifs.map((entry, j) => compileMotif(entry, location + '.motifs[' + j + ']', chapter, point));
    for (const role of ['command', 'cooperation']) {
      const entries = input[role] ?? [];
      if (!Array.isArray(entries) || entries.length > 4) throw new Error(location + '.' + role + ' 需要至多四项的数组');
      entries.forEach((entry, j) => {
        motifs.push(operationalCue(entry, location + '.' + role + '[' + j + ']', chapter, point, role));
        if (role === 'command') commandSides.add(entry.faction);
        else cooperationSides.add(entry.faction);
      });
      if (role === 'cooperation' && entries.length) cooperationChapters++;
    }
    if (i === 0) {
      deploymentAt = round(Math.max(deploymentAt, Math.min(opening?.end ?? deploymentAt, contentEnd - 3.2)));
      const firstFaction = motifs.find((item) => item.type === 'unit')?.faction;
      for (const item of motifs) {
        if (item.type === 'arrow' && item.arrowhead && item.t0 < deploymentAt) {
          item.t1 = round(item.t1 + deploymentAt - item.t0);
          item.t0 = deploymentAt;
        }
        if (item.type !== 'unit' || item.t0 >= deploymentAt + 0.45) continue;
        const start = Math.max(item.t0, deploymentAt + (item.faction === firstFaction ? 0 : 0.50));
        if (item.move) {
          const length = item.move.t1 - item.move.t0;
          item.move.t0 = round(start);
          item.move.t1 = round(Math.min(item.t1, start + length));
        }
        item.t0 = round(start);
      }
    }
    const hasDirection = motifs.some((m) => m.type === 'arrow' && m.arrowhead);
    if (kind === 'advance' && !hasDirection) throw new Error(location + ' 的 advance 需要带方向的阵营路线');
    if (kind === 'turning' && !hasDirection && !motifs.some((m) => m.type === 'card')) {
      throw new Error(location + ' 的 turning 需要带方向的阵营路线或信息卡');
    }
    if (kind !== 'battle' && input.engagement !== undefined) throw new Error(location + ' 仅 battle 章节可配 engagement');
    const contact = kind === 'battle' ? contactCue(input.engagement, location + '.engagement', chapter, point, atlas) : null;
    const battleResult = contact ? {
      type: 'card',
      operation: 'result',
      faction: 'dark',
      at: contact.at,
      title: '战果',
      lines: [contact.result, legendItems[0].label + '：' + contact.losses.red, legendItems[1].label + '：' + contact.losses.blue],
      t0: round(Math.min(contact.t1 + 0.1, chapter.contentEnd - 3)),
      t1: round(chapter.contentEnd - 0.15),
    } : null;

    const declaredZones = input.control ?? [];
    if (!Array.isArray(declaredZones) || declaredZones.length > 8) throw new Error(location + '.control 每章至多八个控制区');
    const chapterZones = [];
    for (const [j, entry] of declaredZones.entries()) {
      if (episode.mapRegion === 'china' && entry?.status === undefined) throw new Error(location + ' 的控制区必须填写 status');
      const zone = compileControlZone(entry, location + '.control[' + j + ']', chapter, point);
      elements.push(zone);
      controlSides.add(zone.faction);
      chapterZones.push(zone);
    }
    const captures = input.capture ?? [];
    if (!Array.isArray(captures) || captures.length > 6) throw new Error(location + '.capture 需要至多六项的数组');
    captures.forEach((entry, j) => {
      const where = location + '.capture[' + j + ']';
      fields(entry, where, ['place', 'faction', 'beat']);
      if (!placeNames.includes(entry.place)) throw new Error(where + '.place 需为 episode.places 中的地名');
      const beat = chapterBeat(entry.beat ?? 1, where + '.beat', chapter.count);
      elements.push({
        type: 'capture',
        place: entry.place,
        faction: choices(entry.faction, where + '.faction', ['red', 'blue']),
        at: point(entry.place, where + '.place'),
        t0: round(chapter.t0 + (beat - 1) * BEAT + (beat === 1 ? 1.1 : 0.2)),
      });
    });
    const occupied = chapterZones.filter((zone) => zone.status === 'occupied');
    hasOccupiedArea ||= occupied.length > 0;
    let overviewAt;
    if (input.controlOverview !== undefined) {
      const anchors = input.controlOverview;
      if (!Array.isArray(anchors) || anchors.length < 3 || new Set(anchors).size !== anchors.length ||
          !anchors.every((name) => placeNames.includes(name)) || !occupied.length) {
        throw new Error(location + ' 的占领态势总览需要至少三个不同的战区地名及同章占领区');
      }
      const project = ([lon, lat]) => {
        const y = (lat) => Math.asinh(Math.tan(lat * Math.PI / 180));
        const scale = 256 * 2 ** zoom;
        return [WIDTH / 2 + (lon - focus[0]) * scale / 360, HEIGHT / 2 + (y(focus[1]) - y(lat)) * scale / (2 * Math.PI)];
      };
      for (const name of anchors) {
        const [x, y] = project(point(name, location + '.controlOverview'));
        if (x < 90 || x > WIDTH - 90 || y < 380 || y > HEIGHT - 510) throw new Error(location + ' 的总览地名「' + name + '」超出战区镜头安全范围');
      }
      const points = occupied.flatMap((zone) => zone.path.map(project));
      const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
      if (Math.max(...xs) - Math.min(...xs) < WIDTH * 0.28 && Math.max(...ys) - Math.min(...ys) < HEIGHT * 0.26) {
        throw new Error(location + ' 只有局部据点轮廓，不能作为战役尺度占领态势总览');
      }
      overviewAt = Math.max(...occupied.map((zone) => zone.t0)) + 1.4;
      hasControlOverview = true;
    }
    const airSupport = input.airSupport === undefined ? null : compileAirSupport(input.airSupport, location + '.airSupport', chapter, point);
    if (contact?.units.length && airSupport && airSupport.t0 >= contact.t0 - 0.4) {
      const reveal = contact.t0 + 0.38 * (contact.t1 - contact.t0);
      if (airSupport.t0 < reveal) {
        airSupport.t1 = round(Math.min(chapter.contentEnd - 0.1, airSupport.t1 + reveal - airSupport.t0));
        airSupport.t0 = round(reveal);
      }
    }
    if (atlas) {
      const text = input.captions.flat().filter((line) => typeof line === 'string' && !/没有|未能|未见|取消|缺乏/.test(line)).join(' ');
      if (/飞机|航空兵|空军|空袭|机群|轰炸机|空中支援|空中掩护/.test(text) && !airSupport) {
        throw new Error(location + ' 已提及飞机或空中行动，须配 airSupport 预设（flyover 或 support）');
      }
      if (/飞机支援|飞机掩护|航空兵支援|获得空援|发动空袭|空中支援|空中掩护|飞机轰炸|敌机轰炸|日机轰炸|机群轰炸/.test(text) && airSupport?.variant !== 'support') {
        throw new Error(location + ' 已提及空中支援或空袭，须配 airSupport: support 预设');
      }
      if (/炮火|炮击|重炮|炮兵支援|炮兵开火/.test(text) && !['artillery', 'barrage'].includes(contact?.fire)) {
        throw new Error(location + ' 已提及炮火，须配 engagement.fire: artillery 或 barrage');
      }
      if (/炮火覆盖|持续炮击|炮火准备|弹幕/.test(text) && contact?.fire !== 'barrage') {
        throw new Error(location + ' 已提及持续炮火或炮火覆盖，须配 engagement.fire: barrage');
      }
    }

    if (i === 0 && opening) {
      if (opening.zoom >= zoom) throw new Error('首章战区镜头必须比区域开场更近');
      camera.push({ t: 0, center: opening.center, zoom: opening.zoom });
      camera.push({ t: coverDuration, center: opening.center, zoom: opening.zoom });
      camera.push({ t: opening.hold, center: opening.center, zoom: opening.zoom });
      camera.push({ t: opening.end, center: [...focus], zoom, ease: 'io' });
    } else {
      if (i === 0) {
        camera.push({ t: 0, center: [...focus], zoom: round(zoom - 0.12) });
        camera.push({ t: coverDuration, center: [...focus], zoom: round(zoom - 0.12) });
      }
      camera.push({ t: round(t0 + CAMERA_SETTLE), center: [...focus], zoom, ease: 'io' });
    }
    if (contact?.units.length) {
      camera.push({ t: contact.t0, center: [...focus], zoom });
      camera.push({ t: contactPreview(contact, t0), center: [...focus], zoom: round(Math.min(18, zoom + 0.28)), ease: 'io' });
      if (contact.t1 < t1) {
        const chapterProgress = (contact.t1 - t0) / (t1 - t0);
        camera.push({ t: contact.t1, center: [...focus], zoom: round(zoom + chapterProgress * ZOOM_DRIFT[kind]), ease: 'io' });
      }
    }
    camera.push({ t: t1, center: [...focus], zoom: round(zoom + ZOOM_DRIFT[kind]), ease: 'linear' });
    const previewAt = last ? contentEnd + (archive ? 3 : summaryOnly ? 3 : stats.length ? 9 : 2) :
      contact ? contactPreview(contact, t0) : overviewPreview(motifs, focusPulse);
    timestamp.push({ t0, t1, text: date, chapter: chapterTitle, kind, focus: [...focus], previewAt, ...(overviewAt === undefined ? {} : { overviewAt }) });
    input.captions.forEach((lines, j) => {
      const clean = panelText(lines, location + '.captions[' + j + ']', 16);
      captions.push({ t0: t0 + j * BEAT, t1: t0 + (j + 1) * BEAT, lines: clean, size: 54, hl: captionHighlights(clean, placeNames) });
    });
    elements.push(focusPulse, ...motifs);
    if (contact) elements.push(contact);
    if (battleResult) elements.push(battleResult);
    if (airSupport) elements.push(airSupport);
  }

  for (const element of elements) {
    if (element.type === 'card' && element.operation === 'cooperation' && element.faction === enemy) {
      element.title = '敌军部署';
    }
  }
  const routeChains = new Map();
  for (const element of elements) {
    if (element.type !== 'arrow' || !element.route) continue;
    const chain = routeChains.get(element.route) ?? { faction: element.faction, arrows: [] };
    if (chain.faction !== element.faction) throw new Error('路线「' + element.route + '」的 faction 前后不一致');
    chain.arrows.push(element);
    routeChains.set(element.route, chain);
  }
  for (const [route, chain] of routeChains) {
    chain.arrows.sort((a, b) => a.t0 - b.t0);
    for (let i = 1; i < chain.arrows.length; i++) {
      const previous = chain.arrows[i - 1], current = chain.arrows[i];
      const end = previous.path[previous.path.length - 1], start = current.path[0];
      if (Math.hypot(end[0] - start[0], end[1] - start[1]) > 0.002) {
        throw new Error('路线「' + route + '」的箭头必须首尾相接：前一段终点 ' + end.join(', ') + ' 与后一段起点 ' + start.join(', ') + ' 不一致，请补齐连接段');
      }
    }
  }
  const movingArrows = elements.filter((element) => element.type === 'arrow' && element.arrowhead).sort((a, b) => a.t0 - b.t0);
  const arrivals = [];
  for (const arrow of movingArrows) {
    const at = arrow.path[arrow.path.length - 1];
    const next = movingArrows.find((other) => other.faction === arrow.faction && other.t0 > arrow.t1 &&
      Math.hypot(other.path[0][0] - at[0], other.path[0][1] - at[1]) <= 0.002);
    const t0 = round(arrow.t1 + 0.12);
    const t1 = round(next ? next.t0 - 0.05 : contentEnd - 0.15);
    if (t1 > t0) arrivals.push({ faction: arrow.faction, at, t0, t1 });
  }
  const flagGroups = new Map();
  for (const arrival of arrivals) {
    const key = arrival.faction + '|' + arrival.at.map((value) => value.toFixed(3)).join(',');
    const list = flagGroups.get(key) ?? [];
    list.push(arrival);
    flagGroups.set(key, list);
  }
  for (const list of flagGroups.values()) {
    list.sort((a, b) => a.t0 - b.t0);
    let current = null;
    for (const item of list) {
      if (current && item.t0 <= current.t1 + 0.12) current.t1 = Math.max(current.t1, item.t1);
      else {
        if (current) elements.push({ type: 'flag', ...current });
        current = { ...item };
      }
    }
    if (current) elements.push({ type: 'flag', ...current });
  }

  if (scope === 'campaign' && !['advance', 'battle', 'turning'].every((kind) => timestamp.some((chapter) => chapter.kind === kind))) {
    throw new Error('完整战役必须包含推进、交战和转折章节');
  }
  if (scope === 'campaign' && commandSides.size !== 2) throw new Error('完整战役需要双方均有指挥关系卡');
  if (scope === 'campaign' && (cooperationChapters < 2 || cooperationSides.size !== 2)) throw new Error('完整战役需要至少两个章节展示部队协同卡，并覆盖双方');
  if (scope === 'campaign' && controlSides.size !== 2) throw new Error('完整战役须展示双方据史料标示的控制区');
  if (scope === 'campaign' && episode.mapRegion === 'china' && hasOccupiedArea && !hasControlOverview) {
    throw new Error('完整战役出现占领区时必须有一镜展示战役尺度的占领态势');
  }
  const commandCards = elements.filter((element) => element.type === 'card' && element.operation === 'command').sort((a, b) => a.t0 - b.t0);
  const topCommands = {};
  for (const faction of ['red', 'blue']) {
    const first = commandCards.find((card) => card.faction === faction);
    if (first) topCommands[faction] = first;
  }
  const chiefRole = /主要指挥|总指挥|总司令|司令长官|委员长|统帅|主官|总政委|军委主席/;
  for (const [faction, top] of Object.entries(topCommands)) {
    const duty = top.lines[1] ?? '';
    if (/参与|协助/.test(duty)) throw new Error(faction + '方第一张指挥卡不能把最高主官写成「' + duty + '」；主官必须明确为主要指挥、总司令、司令长官、委员长、总指挥等主官身份');
    if (!chiefRole.test(duty)) throw new Error(faction + '方第一张指挥卡须明确主官身份：role 写主要指挥、总司令、司令长官、委员长、总指挥等，不能只写一般职务');
  }
  if (atlas) {
    for (const engagement of elements.filter((element) => element.type === 'engagement')) {
      for (const faction of ['red', 'blue']) {
        const top = topCommands[faction];
        if (!top) throw new Error('交战前须先用小卡片介绍双方最高将领');
        if (top.t0 >= engagement.t0) throw new Error('交战前须先介绍' + faction + '方最高将领：指挥卡必须在交战开始前出现');
      }
    }
  }
  if (scope === 'campaign') {
    const first = timestamp[0];
    const firstUnits = elements.filter((element) => element.type === 'unit' && element.t0 >= first.t0 && element.t0 < first.t1);
    const counts = { red: 0, blue: 0 };
    for (const unit of firstUnits) counts[unit.faction]++;
    if (counts.red < 2 || counts.blue < 2) throw new Error('完整战役首章需要双方各至少两个 unit 兵力部署标记');
  }
  const end = { t0: contentEnd, line: closingLine };
  if (closingSub !== undefined) end.sub = closingSub;
  if (closingContext !== undefined) end.context = closingContext;
  if (archive) Object.assign(end, { archive, archiveEnd: round(contentEnd + archiveDuration) });
  if (summaryOnly) Object.assign(end, { summaryOnly, statsNote });
  else if (stats.length) Object.assign(end, { stats, statsNote, messageAt: round(contentEnd + archiveDuration + 6) });
  // 控制区图例：让观众知道斜线色块代表哪一方占了哪块地
  const zoneItems = [];
  for (const faction of ['red', 'blue']) {
    const zones = elements.filter((element) => element.type === 'controlZone' && element.faction === faction);
    if (!zones.length) continue;
    const base = legendItems.find((item) => item.faction === faction);
    const kind = zones.some((zone) => zone.status === 'occupied') ? '占领区' : '守备区';
    const combined = base.label + kind;
    zoneItems.push({
      color: base.color,
      faction,
      kind: 'zone',
      label: textUnits(combined) <= 12 ? combined : kind,
    });
  }
  const legend = { t0: coverDuration, t1: contentEnd, items: [...legendItems, ...zoneItems] };
  let progress;
  if (story.progress !== undefined) {
    fields(story.progress, 'story.progress', ['labels']);
    if (!Array.isArray(story.progress.labels) || story.progress.labels.length !== timestamp.length) {
      throw new Error('story.progress.labels 需要与章节一一对应，共 ' + timestamp.length + ' 项');
    }
    progress = {
      t0: coverDuration,
      t1: contentEnd,
      nodes: timestamp.map((chapter, i) => ({
        t: chapter.t0,
        label: displayText(story.progress.labels[i], 'story.progress.labels[' + i + ']', 8),
      })),
    };
  }
  let inset;
  if (story.inset !== undefined) {
    fields(story.inset, 'story.inset', ['bbox', 'label']);
    const box = story.inset.bbox ?? episode.areas[0].bbox;
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || !(box[0] < box[2] && box[1] < box[3])) {
      throw new Error('story.inset.bbox 需要按西、南、东、北给出有效范围');
    }
    inset = {
      t0: coverDuration,
      t1: contentEnd,
      bbox: [...box],
      ...(story.inset.label === undefined ? {} : { label: displayText(story.inset.label, 'story.inset.label', 10) }),
    };
  }
  const mismatch = inspectNarratedRoutes({ timestamp, captions, elements, legend }).find((check) => !check.matches.length);
  if (mismatch) throw new Error(narratedRouteError(mismatch));
  const duration = contentEnd + closingDuration;
  if (scope === 'campaign' && duration < MIN_CAMPAIGN_DURATION) {
    throw new Error(`完整战役成片时长为 ${duration} 秒，至少需要 ${MIN_CAMPAIGN_DURATION} 秒（含封面和片尾）。请补充有史料依据的章节或字幕节拍。`);
  }
  return {
    id: episode.id, w: WIDTH, h: HEIGHT, fps: FPS, duration,
    geo: 'geo/geo.json', presentation: 'cinematic', title, detailZoom, captionY: 1490, hudTopInset: HUD_TOP_INSET, watermark, cityStyles,
    ...(atlas ? { atlas } : {}),
    ...(opening ? { regionalOpening: opening } : {}),
    ...(Object.keys(factionColors).length ? { factionColors } : {}),
    cover, deploymentAt,
    ...(warnings.length ? { warnings } : {}),
    camera, timestamp, legend, captions, elements, end,
    ...(progress ? { progress } : {}),
    ...(inset ? { inset } : {}),
  };
}

function readInput(directory, file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(file + ' 无法读取：' + error.message);
  }
}

function main(directory) {
  if (!directory) throw new Error('用法: node compile_story.mjs <单集目录>');
  const target = path.resolve(directory, 'scene.json');
  const scene = buildScene(readInput(directory, 'episode.json'), readInput(directory, 'story.json'));
  const temp = target + '.' + process.pid + '.tmp';
  const file = fs.openSync(temp, 'wx');
  try {
    try {
      fs.writeFileSync(file, JSON.stringify(scene, null, 2) + '\n');
    } finally {
      fs.closeSync(file);
    }
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  console.log('已编译 ' + target + '（' + scene.timestamp.length + ' 章，' + scene.duration + ' 秒）');
  for (const warning of scene.warnings || []) console.warn('分镜提示：' + warning);
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (error) {
    console.error('分镜编译失败：' + error.message);
    process.exitCode = 1;
  }
}
