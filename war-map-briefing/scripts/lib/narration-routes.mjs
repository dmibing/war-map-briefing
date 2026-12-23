const DIGITS = '零一二三四五六七八九';
const ACTION = /(?:分进(?:合击)?|合击|合围|进攻|出击|进逼|推进|反攻|反击|攻向|扑向|会攻|突击|北上|南下|西进|东进|渡河|西渡|东渡|突围|撤退|撤离|后撤|转移|增援|迂回|包抄)/;
const RETREAT = /突围|撤退|撤离|后撤|转移/;

function routeCount(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const normalized = value.replaceAll('两', '二');
  if (normalized.includes('十')) {
    const [tens, units] = normalized.split('十');
    return (tens ? DIGITS.indexOf(tens) : 1) * 10 + (units ? DIGITS.indexOf(units) : 0);
  }
  return DIGITS.indexOf(normalized);
}

function factionMention(line, legend) {
  let faction, last = -1;
  for (const [i, item] of (legend?.items || []).slice(0, 2).entries()) {
    const label = item.label || '';
    const aliases = [label];
    if (/日军|日方|日本军/.test(label)) aliases.push('日军', '日本军', '日方');
    if (/国民党军|国民革命军|中国军队|国军/.test(label)) aliases.push('国民党军', '国民革命军', '中国军队', '国军');
    for (const alias of aliases.filter(Boolean)) {
      const at = line.lastIndexOf(alias);
      if (at > last) { faction = item.faction ?? ['red', 'blue'][i]; last = at; }
    }
  }
  return faction;
}

function routeClaims(text, legend, from, until) {
  const claims = [];
  for (const match of text.matchAll(/(?<![\d一二三四五六七八九十两第])([\d一二三四五六七八九十两]{1,3})路/g)) {
    const count = routeCount(match[1]);
    const before = text.slice(0, match.index);
    const rest = text.slice(match.index + match[0].length)
      .replace(/^[\s、]*(?:大军|部队|兵力|纵队)?\s*(?:分别|同时)?\s*/, '');
    const action = rest.match(ACTION);
    const describesAction = action && (action.index === 0 || /^(?:从|自|由|沿|向)[^，。；]{0,14}$/.test(rest.slice(0, action.index)));
    if (count < 2 || count > 99 || (!/(?:兵分|分成|分为)$/.test(before) && !describesAction)) continue;
    // 「预备兵分」「未能三路合击」描述计划或未发生的行动，应由成片审阅核对其表现。
    if (/(?:计划|拟|原定|企图|未能|未形成|并未|准备|预计)(?:兵分|分成|分为)?$/.test(before)) continue;
    claims.push({ count, text, from, until, faction: factionMention(before, legend),
      intent: describesAction && RETREAT.test(action[0]) ? 'withdrawal' : 'movement' });
  }
  return claims;
}

function distinctRoutes(arrows) {
  const routes = new Set(), paths = new Set();
  return arrows.filter((arrow) => {
    const path = arrow.path.map((point) => point.map((n) => n.toFixed(4)).join(',')).join('|');
    if ((arrow.route && routes.has(arrow.route)) || paths.has(path)) return false;
    if (arrow.route) routes.add(arrow.route);
    paths.add(path);
    return true;
  });
}

export function inspectNarratedRoutes(scene) {
  const checks = [];
  for (const chapter of scene.timestamp || []) {
    const title = chapter.chapter || '';
    const captions = (scene.captions || []).filter((caption) => caption.t0 >= chapter.t0 && caption.t0 < chapter.t1);
    const claims = [
      ...routeClaims(title, scene.legend, chapter.t0, chapter.t1),
      ...captions.flatMap((caption) => routeClaims(caption.lines.join(''), scene.legend, caption.t0,
        Math.min(chapter.t1, caption.t1 + (caption.t1 - caption.t0)))),
    ];
    for (const claim of claims) {
      const arrows = (scene.elements || []).filter((element) => element.type === 'arrow' && element.arrowhead !== false &&
        Array.isArray(element.path) && element.path.length >= 2 && element.t0 >= chapter.t0 && element.t0 < chapter.t1 &&
        (element.intent ?? (element.style === 'dashed' ? 'withdrawal' : 'movement')) === claim.intent);
      const times = [...new Set([claim.from, ...arrows.map((arrow) => (arrow.t1 ?? arrow.t0 + 2) + 0.12)])]
        .filter((time) => time >= claim.from && time <= claim.until - 0.65).sort((a, b) => a - b);
      let best = 0;
      const matches = [];
      for (const faction of claim.faction ? [claim.faction] : ['red', 'blue']) {
        for (const time of times) {
          const visible = distinctRoutes(arrows.filter((arrow) => arrow.faction === faction &&
            (arrow.t1 ?? arrow.t0 + 2) <= time && (arrow.t2 ?? chapter.t1) >= time + 0.65));
          best = Math.max(best, visible.length);
          if (visible.length === claim.count) matches.push({ time: time + 0.30, arrows: visible });
        }
      }
      checks.push({ ...claim, title, best, matches });
    }
  }
  return checks;
}

export function narratedRouteError(check) {
  const timing = check.best === check.count ? '没有留出足够的同屏时间' : `可同时辨认的同阵营独立箭头最多为 ${check.best} 条`;
  return `「${check.title}」的「${check.text}」要求 ${check.count} 路，${timing}。请按史料调整箭头或改正字幕。`;
}
