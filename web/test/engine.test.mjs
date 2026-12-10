// Runs the exact Cypher the browser runs (web/src/cypher), on the same payload, in Node with Relate WASM.
// `npm test` from web/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import init, { RelateDb } from '@relate/relate-wasm';
import { createEngine, missedConnections, statements, q } from '../src/engine.js';
import { loadQueries } from './queries.mjs';

const data = JSON.parse(readFileSync(new URL('../public/demo.json', import.meta.url), 'utf8'));
await init({ module_or_path: readFileSync(new URL('../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
const Q = loadQueries();
const engine = createEngine(new RelateDb(false, 'hybrid-search'), Q);
const stats = engine.build(data);
engine.apply(0);
const trip = new Map(data.trips.map((t) => [t.id, t]));
const stationOf = new Map(data.stops.map((s) => [s.id, s.station]));
const live0 = new Map(Object.entries(data.snapshots[0].live).flatMap(([t, evs]) => evs.map(([s, ra, rd]) => [`${t}|${s}`, { ra, rd }])));

test('the graph holds the whole payload', () => {
  assert.equal(stats.lines, Object.keys(data.lines).length);
  assert.equal(stats.stations, data.stations.length);
  assert.equal(stats.stops, data.stops.length);
  assert.equal(stats.trips, data.trips.length);
  assert.equal(stats.transfers, data.transfers.length);
  assert.equal(stats.alerts, data.alerts.length);
  assert.match(String(stats.version), /^1\.5/);
});

test('missed: works on the timetable, missed live, on two different lines', () => {
  const rows = engine.missed();
  assert.ok(rows.length > 0, 'the recorded hour has missed connections');
  for (const r of rows) {
    assert.notEqual(r.feeder, r.connect);
    assert.ok(r.sd >= r.sa + r.walk && r.sd <= r.sa + 1800, 'connects on the timetable');
    assert.ok(r.rd < r.ra + r.walk, 'missed live');
    assert.equal(r.short_by, r.ra + r.walk - r.rd);
  }
});

test('missed: a connection counts only if every walking route between the two trains misses', () => {
  for (const { ta, tb } of engine.missed()) {
    for (const x of data.transfers) {
      const A = live0.get(`${ta}|${x.a}`), B = live0.get(`${tb}|${x.b}`);
      if (!A || !B || A.ra == null || B.rd == null) continue;
      assert.ok(B.rd < A.ra + x.min_time, `${ta}->${tb} can still be made via ${x.a}->${x.b}`);
    }
  }
});

test('next chance: the next train to the same destination, from a platform the rider can walk to', () => {
  const rows = missedConnections(engine.missed());
  const withNext = rows.filter((r) => r.next);
  assert.ok(withNext.length > 0);
  for (const r of withNext) {
    const n = trip.get(r.next.trip), c = trip.get(r.tb);
    assert.equal(n.line, c.line);
    assert.equal(n.headsign, c.headsign, 'same destination: never the other branch');
    assert.notEqual(r.next.trip, r.tb);
    assert.ok(r.next.dep >= r.ra + r.next.walk, 'leaves after the rider has walked to its platform');
    assert.equal(r.next.to, c.headsign);
  }
});

test('journeys only: the connecting train goes somewhere the first train does not', () => {
  const stationsAfter = (id, stop) => {
    const t = trip.get(id), i = t.events.findIndex((e) => e[0] === stop);
    return new Set(t.events.slice(i + 1).map((e) => stationOf.get(e[0])));
  };
  const rows = engine.missed();
  for (const r of rows) {
    const a = stationsAfter(r.ta, r.stop_a), b = stationsAfter(r.tb, r.stop_b);
    assert.ok([...b].some((st) => !a.has(st)), `${r.feeder} to ${r.connect} at ${r.at} takes the rider nowhere new`);
  }
  const all = engine.missed(true);
  assert.ok(all.length >= rows.filter((r) => r.predicted).length, 'predicted app rows are a subset of benchmark pairs');
});

test('snapshots: applying the feed as it updated changes the answer', () => {
  const keys = data.snapshots.map((_, i) => { engine.apply(i); return missedConnections(engine.missed()).map((r) => `${r.ta}|${r.tb}`).sort().join(','); });
  engine.apply(0);
  assert.ok(new Set(keys).size > 1, 'at least one snapshot changes the set of missed connections');
});

const inForce = (res, t) => {
  const byId = new Map(data.alerts.map((a) => [a.id, a]));
  for (const a of res) assert.ok(byId.get(a.id).active_from <= t && byId.get(a.id).active_to >= t, `${a.id} in force`);
  for (let i = 1; i < res.length; i++) assert.ok(res[i - 1].score >= res[i].score, 'ranked');
};
const chip = (label) => data.chips.find((c) => c.label.startsWith(label));

test('alert search: meaning and words fused in one SEARCH, only alerts in force, ranked', () => {
  const t = data.meta.at;
  const res = engine.hybrid(chip('elevator').emb, chip('elevator').label, t);
  assert.ok(res.length > 0 && res.length <= 5);
  inForce(res, t);
  // the vector alone ranks escalators first for this question; the words put real elevator outages on top
  assert.match(res[0].header, /Elevator/);
});

test('alert search by your own words: full-text only, safe with any typed text', () => {
  const t = data.meta.at;
  const res = engine.words('elevator', t);
  assert.ok(res.length > 0);
  inForce(res, t);
  for (const a of res) assert.match(a.header, /elevator/i);
  assert.doesNotThrow(() => engine.words('elevator? "out" (of) service! a:b ~ * / \\ && ||', t));
  assert.deepEqual(engine.words('   ', t), []);
});

test('hold: making the connecting train wait long enough saves that connection', () => {
  const m = missedConnections(engine.missed()).find((r) => r.seq_b != null && r.ra >= data.snapshots[0].ts);
  const out = engine.hold(m.tb, m.seq_b, m.short_by + 30);
  assert.ok(out.saved.some((r) => r.ta === m.ta && r.tb === m.tb), 'the held connection is saved');
  assert.equal(missedConnections(engine.missed()).filter((r) => r.ra >= out.at && r.ra <= out.at + 3600).length, out.before, 'the snapshot is restored afterwards');
});

test('hold: evaluated in the forecast the warning came from, then the current forecast is restored', () => {
  engine.apply(0);
  const m = missedConnections(engine.missed()).find((r) => r.seq_b != null && r.short_by > 0 && r.short_by < 55
    && r.ra >= data.snapshots[0].ts && r.ra <= data.snapshots[0].ts + 3600);
  assert.ok(m, 'a shortfall within the forecast hour');
  const later = data.snapshots.length - 1;
  engine.apply(later);
  const now = missedConnections(engine.missed()).length;
  const out = engine.hold(m.tb, m.seq_b, 60, 0);
  assert.ok(out.saved.some((r) => r.ta === m.ta && r.tb === m.tb), 'saved in the 0th forecast');
  assert.equal(out.at, data.snapshots[0].ts);
  assert.equal(engine.snapshot, later, 'current snapshot restored');
  assert.equal(missedConnections(engine.missed()).length, now);
  engine.apply(0);
});

test('the query drawer is read-only', () => {
  assert.throws(() => engine.read('MATCH (s:Stop) SET s.name = "x"'), /read-only/);
  assert.equal(engine.read('MATCH (l:Line) RETURN count(l) AS n')[0].n, stats.lines);
  assert.deepEqual(engine.read(Q.missed), engine.missed());
});

test('displayed queries fit the panel: no line longer than 44 characters', () => {
  for (const name of ['missed', 'hybrid', 'words', 'hold', 'build/6_stop_plans']) for (const line of Q[name].split('\n')) assert.ok(line.length <= 44, `${name}: ${line}`);
  assert.ok(statements(Q['build/9_alert_links']).length === 2);
});

test('planned connections: one feeder and headsign per station', () => {
  for (let i = 0; i < data.snapshots.length; i++) {
    engine.apply(i);
    const keys = missedConnections(engine.missed()).map((r) => `${r.ta}|${r.connect_to}|${r.at}`);
    assert.equal(new Set(keys).size, keys.length);
  }
  engine.apply(0);
});

// No ORDER BY governs the outer query. Compare the complete row multiset,
// including duplicates and next-chance maps, then compare UI representatives.
const rowOrder = (rows) => rows.slice().sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
test('weekday: graph plans and original queries return identical rows on all seven snapshots', () => {
  const db = new RelateDb(false, 'hybrid-search');
  const fast = createEngine(db, Q);
  const legacy = readFileSync(new URL('./fixtures/legacy-missed.cypher', import.meta.url), 'utf8');
  fast.build(data);
  try {
    assert.equal(data.snapshots.length, 7);
    for (let i = 0; i < data.snapshots.length; i++) {
      fast.apply(i);
      const original = q(db, legacy, { all: false });
      const indexed = fast.missed();
      assert.equal(JSON.stringify(rowOrder(indexed)), JSON.stringify(rowOrder(original)), `every byte at snapshot ${i}`);
      assert.deepEqual(rowOrder(missedConnections(indexed)), rowOrder(missedConnections(original)), `UI representatives at snapshot ${i}`);
    }
    const plans = () => q(db, 'MATCH (a)-[p:PLANS]->(b) RETURN a.id AS a, b.id AS b, properties(p) AS p');
    const timetable = plans();
    assert.ok(timetable.length > 0, 'plans exist before any forecast');
    fast.apply(0);
    const m = missedConnections(fast.missed()).find((r) => r.seq_b != null && r.ra >= data.snapshots[0].ts);
    const times = q(db, Q.hold_before, { tb: m.tb });
    try {
      q(db, Q.hold, { tb: m.tb, seq: m.seq_b, hold: m.short_by + 30 });
      const expected = q(db, legacy, { all: false }).filter((r) => r.ta === m.tb || r.tb === m.tb);
      assert.deepEqual(rowOrder(fast.missed(false, m.tb)), rowOrder(expected), 'targeted held rows match the full legacy rule');
      assert.deepEqual(plans(), timetable, 'holds change predictions, not plans');
    } finally { q(db, Q.hold_restore, { tb: m.tb, rows: times }); }
    const reopened = createEngine(db, { ...Q, 'build/6_stop_plans': 'INVALID: must not rebuild on attach' });
    reopened.attach(data); reopened.apply(0);
    assert.deepEqual(rowOrder(reopened.missed()), rowOrder(fast.missed()), 'attached stores reuse graph plans');
    assert.deepEqual(plans(), timetable);
  } finally { db.free(); }
});
