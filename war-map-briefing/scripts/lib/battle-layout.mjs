export function annotationFree(box, others, pad) {
  return !others.some((other) => box.x < other.x + other.w + pad && box.x + box.w + pad > other.x &&
    box.y < other.y + other.h + pad && box.y + box.h + pad > other.y);
}

export function battleBox([x, y], { w, h }, [dx, dy]) {
  return { x: x + dx - w / 2, y: y + dy - h / 2, w, h };
}

export function battleBoxFits(box, bounds, obstacles, gap) {
  return box.x >= bounds.left && box.x + box.w <= bounds.right && box.y >= bounds.top &&
    box.y + box.h <= bounds.bottom && annotationFree(box, obstacles, gap);
}

function fitUnits(indices, sizes, frames, bounds, scale) {
  const occupied = frames.map((frame) => [...frame.obstacles]);
  const slots = new Map();
  for (const index of indices) {
    const mid = frames[Math.floor(frames.length / 2)];
    const side = mid.anchors[index][0] < mid.contactX ? -1 : 1;
    const offsets = [[0, 0]];
    for (const gap of [54, 92, 138, 192, 246]) {
      offsets.push([0, -gap], [0, gap], [side * gap, 0], [side * gap, -gap * 0.65],
        [side * gap, gap * 0.65], [-side * gap, -gap * 0.65], [-side * gap, gap * 0.65]);
    }
    for (const raw of offsets) {
      const offset = raw.map((value) => value * scale);
      const boxes = frames.map((frame) => battleBox(frame.anchors[index], sizes[index], offset));
      if (!boxes.every((box, i) => battleBoxFits(box, bounds, occupied[i], 8 * scale))) continue;
      slots.set(index, offset);
      boxes.forEach((box, i) => occupied[i].push(box));
      break;
    }
  }
  return slots;
}

export function planBattleCards(units, sizes, frames, bounds, scale) {
  const indices = units.map((_, i) => i);
  if (!frames.length) return [];
  const all = fitUnits(indices, sizes, frames, bounds, scale);
  if (all.size === units.length || frames.length < 2) return [{ from: 0, slots: all }];

  // 每批优先保留双方各自的首要部队，并给剩余部队单独的出场时段。
  const order = new Map();
  const batches = [[], []];
  for (const [i, unit] of units.entries()) {
    const index = order.get(unit.faction) ?? 0;
    order.set(unit.faction, index + 1);
    batches[index % 2].push(i);
  }
  if (!batches[1].length) return [{ from: 0, slots: all }];
  const split = 0.63;
  return batches.map((batch, index) => {
    const interval = frames.filter(({ phase }) => index ? phase >= split : phase <= split);
    return { from: index ? split : 0, slots: fitUnits(batch, sizes, interval.length ? interval : frames, bounds, scale) };
  });
}
