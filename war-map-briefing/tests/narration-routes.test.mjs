import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectNarratedRoutes } from '../scripts/lib/narration-routes.mjs';

const arrow = (y, options = {}) => ({ type: 'arrow', faction: 'blue', arrowhead: true, intent: 'movement',
  t0: 2, t1: 4, t2: 11, path: [[110, y], [111, y], [112, y]], ...options });

const scene = (arrows, lines = ['日军三路分进合击']) => ({
  timestamp: [{ t0: 0, t1: 12, chapter: '战况' }], captions: [{ t0: 0, t1: 4, lines }], elements: arrows,
  legend: { items: [{ label: '中国军队' }, { label: '日军' }] },
});

test('routed narration requires the named side and the right kind of arrow', () => {
  const opposing = arrow(4, { faction: 'red' });
  const road = arrow(5, { arrowhead: false, intent: 'road' });
  const retreat = arrow(6, { intent: 'withdrawal' });
  const arrows = [arrow(1), arrow(2), opposing, road, retreat];
  assert.equal(inspectNarratedRoutes(scene(arrows))[0].matches.length, 0);
  const [check] = inspectNarratedRoutes(scene([...arrows, arrow(3, { t0: 4, t1: 6 })]));
  assert.ok(check.matches.some((entry) => entry.arrows.length === 3));
});

test('late routes, duplicate paths, and segments of one route cannot inflate the count', () => {
  const first = arrow(1, { route: '北路' });
  assert.equal(inspectNarratedRoutes(scene([first, arrow(2), arrow(1)]))[0].matches.length, 0);
  assert.equal(inspectNarratedRoutes(scene([first, arrow(2), arrow(3, { route: '北路' })]))[0].matches.length, 0);
  assert.equal(inspectNarratedRoutes(scene([first, arrow(2), arrow(3, { t0: 8, t1: 9 })]))[0].matches.length, 0);
});

test('numeric road labels and an unexecuted plan do not declare attack routes', () => {
  assert.deepEqual(inspectNarratedRoutes(scene([], ['第13路军抵达', '日军原定三路合击'])), []);
});
