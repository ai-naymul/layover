import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTrips, setLive, trainAt } from '../src/trains.js';

test('train interpolation reuses stop arrays in both modes and refreshes them on snapshots', () => {
  const [trip] = buildTrips({ trips: [{ id: 't', mid: 1000, events: [['a', 1, 0, 10], ['b', 2, 100, 110], ['c', 3, null, null]] }] }, (s) => s);
  setLive([trip], { live: { t: [['a', 1020, 1030], ['b', 1120, 1130]] } });
  const { liveEvents, scheduleEvents } = trip;
  trip.timed.filter = () => assert.fail('per-frame stop filtering');
  assert.equal(trainAt(trip, 1075, true).p, 0.5);
  assert.equal(trainAt(trip, 1055, false).p, 0.5);
  assert.equal(trainAt(trip, 900, true), null);
  assert.equal(trip.liveEvents, liveEvents);
  assert.equal(trip.scheduleEvents, scheduleEvents);
  setLive([trip], { live: { t: [['a', 1040, 1050], ['b', 1140, 1150]] } });
  assert.equal(trainAt(trip, 1095, true).p, 0.5);
  assert.notEqual(trip.liveEvents, liveEvents);
});
