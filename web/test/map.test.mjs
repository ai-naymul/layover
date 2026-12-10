import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDOM, Node } from './dom.mjs';
installDOM();
const { TransitMap } = await import('../src/map.js');

test('train tags do not accumulate in the cached station collision boxes', () => {
  const map = Object.assign(Object.create(TransitMap.prototype), {
    trains: new Map(), gTrains: new Node('g'), labelBoxes: [], cam: { k: 1, x: 0, y: 0 },
  });
  for (let i = 0; i < 120; i++) { map.setTrains([{ id: 'a', route: 'Red', wx: i, wy: 0, delay: 200, hot: true, fade: 1 }]); map.flush(); }
  assert.equal(map.labelBoxes.length, 0);
});

test('unchanged markers leave label placement cached and invalidations batch into one frame', () => {
  let placements = 0;
  const map = Object.assign(Object.create(TransitMap.prototype), {
    stations: new Map(), markers: new Map(), arcs: new Map(), selectedArcs: new Map(),
    drawLabels() { placements++; },
  });
  map.setMissed(new Map(), []); map.flush();
  map.setMissed(new Map(), []); map.flush();
  assert.equal(placements, 0);
  map.placeLabels(); map.placeLabels(); map.flush();
  assert.equal(placements, 1);
});
