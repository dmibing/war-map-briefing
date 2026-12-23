import assert from 'node:assert/strict';
import test from 'node:test';
import { battleBox, battleBoxFits, planBattleCards } from '../scripts/lib/battle-layout.mjs';

test('a card uses one safe offset across a moving camera and a growing route', () => {
  const bounds = { left: 0, right: 550, top: 0, bottom: 650 };
  const units = [{ faction: 'red' }, { faction: 'blue' }];
  const sizes = [{ w: 110, h: 45 }, { w: 110, h: 45 }];
  const frames = [
    { phase: 0.2, contactX: 250, anchors: [[170, 260], [320, 260]], obstacles: [] },
    { phase: 0.7, contactX: 260, anchors: [[200, 265], [330, 280]], obstacles: [{ x: 135, y: 241, w: 120, h: 50 }] },
  ];
  const plan = planBattleCards(units, sizes, frames, bounds, 1);
  assert.equal(plan.length, 1);
  assert.notDeepEqual(plan[0].slots.get(0), [0, 0]);
  for (const frame of frames) {
    const boxes = sizes.map((size, index) => battleBox(frame.anchors[index], size, plan[0].slots.get(index)));
    assert.ok(battleBoxFits(boxes[0], bounds, [...frame.obstacles, boxes[1]], 8));
    assert.ok(battleBoxFits(boxes[1], bounds, frame.obstacles, 8));
  }
});
