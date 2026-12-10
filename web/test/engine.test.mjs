// Runs the exact Cypher the browser runs (web/src/cypher), on the same payload, in Node with Relate WASM.
// `npm test` from web/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import init, { RelateDb } from '@relate/relate-wasm';
import { createEngine, missedConnections, statements, q } from '../src/engine.js';
import { loadQueries } from './queries.mjs';
import { captureBootstrap } from '../bootstrap.mjs';
import { layoutMatchedPath, matchedPathHTML } from '../src/matched-path.js';

const data = JSON.parse(readFileSync(new URL('../public/demo.json', import.meta.url), 'utf8'));
await init({ module_or_path: readFileSync(new URL('../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
const Q = loadQueries();
const db = new RelateDb(false, 'hybrid-search');
const engine = createEngine(db, Q);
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
  const ahead = (t, stop) => {
    const ev = t.events.filter((e) => e[1] != null).sort((a, b) => a[1] - b[1]);
    const i = ev.findIndex((e) => e[0] === stop);
    return ev.slice(i + 1).map((e) => stationOf.get(e[0]));
  };
  for (const r of withNext) {
    const n = trip.get(r.next.trip), c = trip.get(r.tb);
    const want = ahead(c, r.stop_b), goes = new Set(ahead(n, r.next.stop));
    assert.ok(goes.has(want[0]) && goes.has(want[want.length - 1]), `${r.next.trip} reaches the missed train's next and last stations: never the other branch`);
    assert.notEqual(r.next.trip, r.tb);
    assert.equal(r.next.line, n.line);
    assert.ok(r.next.dep >= r.ra + r.next.walk, 'leaves after the rider has walked to its platform');
  }
  // the red team's case: a Green C train from the same platform reaches Government Center before the next Green B
  const gc = rows.find((r) => r.connect === 'Green-B' && r.connect_to === 'Government Center' && r.at === 'Park Street' && r.next?.line === 'Green-C');
  assert.ok(gc, 'a reachable Green C train to Government Center counts as the next chance');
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
  for (let i = 1; i < res.length; i++) assert.ok(Number(res[i - 1].connected) > Number(res[i].connected) || res[i - 1].score >= res[i].score, 'ranked by transfer connectivity, then score');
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
  assert.ok(engine.missed().some((r) => r.ta === m.ta && r.tb === m.tb), 'the snapshot is restored afterwards');
  assert.equal(out.after, out.before - out.saved.length + out.broken.length);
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
  for (const name of ['missed', 'path', 'hybrid', 'words', 'hold', 'hold_cohort', 'hold_feasibility', 'outcome', 'build/6_stop_plans']) for (const line of Q[name].split('\n')) assert.ok(line.length <= 44, `${name}: ${line}`);
  assert.ok(statements(Q['build/9_alert_links']).length === 2);
});

test('path query returns the actual warning subgraph, with IDs, labels, endpoints and forecast properties', () => {
  engine.apply(0);
  const m = engine.missed().find((r) => r.ta === '77744705' && r.tb === '77797588');
  assert.ok(m?.next);
  const graph = engine.path(m);
  assert.equal(graph.nodes.length, 9);
  assert.equal(graph.relationships.length, 10);
  assert.deepEqual(graph.nodes.reduce((counts, n) => ({ ...counts, [n.labels[0]]: (counts[n.labels[0]] ?? 0) + 1 }), {}),
    { Trip: 3, Line: 2, Stop: 2, Station: 2 });
  assert.deepEqual(graph.relationships.reduce((counts, r) => ({ ...counts, [r.type]: (counts[r.type] ?? 0) + 1 }), {}),
    { ON: 3, STOPS_AT: 3, AT: 2, TRANSFER: 1, PLANS: 1 });
  const node = (id) => graph.nodes.find((n) => n.id === id);
  const rel = (type, source) => graph.relationships.find((r) => r.type === type && r.source === source);
  assert.equal(node(graph.roles.feeder).properties.id, m.ta);
  assert.equal(node(graph.roles.missed).properties.id, m.tb);
  assert.equal(node(graph.roles.arrival).properties.id, m.stop_a);
  assert.equal(node(graph.roles.connecting).properties.id, m.stop_b);
  assert.equal(node(graph.roles.next).properties.id, m.next.trip);
  assert.equal(rel('STOPS_AT', graph.roles.feeder).properties.ra, m.ra);
  assert.equal(rel('STOPS_AT', graph.roles.missed).properties.rd, m.rd);
  assert.equal(rel('STOPS_AT', graph.roles.missed).properties.sd, m.sd);
  assert.equal(rel('STOPS_AT', graph.roles.next).properties.rd, m.next.dep);
  assert.equal(rel('TRANSFER', graph.roles.arrival).properties.min_time, m.walk);
  assert.equal(rel('PLANS', graph.roles.feeder).target, graph.roles.missed);
  assert.equal(graph.roles.nextStop, graph.roles.connecting, 'one node for a shared platform');
  for (const r of graph.relationships) {
    assert.ok(node(r.source) && node(r.target));
    assert.equal(typeof r.id, 'number');
  }
  engine.apply(data.snapshots.length - 1);
  const before = engine.missed();
  assert.deepEqual(engine.path(m, 0), graph, 'read the warning forecast after the replay clock moves');
  assert.equal(engine.snapshot, data.snapshots.length - 1);
  assert.deepEqual(engine.missed(), before);
  engine.apply(0);
});

test('matched view renders exactly one node and arrow per returned entity and fits narrow and wide panels', () => {
  engine.apply(0);
  // Cover shared stations, alternate next platforms, and absent next trains as well as interstation walks.
  const rows = missedConnections(engine.missed());
  const examples = [rows.find((m) => m.at !== m.dest && m.next),
    rows.find((m) => m.at === m.dest && m.next), rows.find((m) => !m.next),
    rows.find((m) => m.next && m.next.at !== m.dest),
    rows.find((m) => m.feeder.startsWith('CR-') || m.connect.startsWith('CR-'))].filter(Boolean);
  for (const m of examples) {
    const graph = engine.path(m);
    assert.ok(graph);
    // Desktop panels at 1440 and 1280, the 390 phone sheet, and a wider sheet.
    for (const width of [320, 338, 346.8, 348, 720]) {
      const html = matchedPathHTML(graph, width), layout = layoutMatchedPath(graph, width);
      if (graph.relationships.some((e) => e.type === 'STOPS_AT' && e.source !== graph.roles.feeder && e.properties.rd == null))
        assert.match(html, /timetable, no prediction yet/);
      assert.equal((html.match(/data-node-id=/g) ?? []).length, graph.nodes.length);
      assert.equal((html.match(/marker-end=/g) ?? []).length, graph.relationships.length);
      assert.equal(new Set(layout.nodes.map((n) => n.id)).size, graph.nodes.length);
      for (const n of layout.nodes) {
        assert.ok(n.x - n.w / 2 >= 0 && n.x + n.w / 2 <= layout.width);
        assert.ok(n.y - n.h / 2 >= 0 && n.y + n.h / 2 <= layout.height);
        assert.ok(n.label.every((line) => line.length <= 17), 'long names and IDs fit their labels');
      }
      assert.equal(layout.wide, width >= 620);
    }
  }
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


test('generated startup data and restored plans preserve all seven complete forecasts and a hold', () => {
  const bootstrap = captureBootstrap(engine, db);
  const restoredDb = new RelateDb(false, 'hybrid-search');
  try {
    const restored = createEngine(restoredDb, Q);
    restored.build(data, { plans: bootstrap.plans });
    restored.prime(0, bootstrap.raw, bootstrap.result, bootstrap.omitted);
    restored.apply(0);
    assert.deepEqual(restored.resolved(), bootstrap.result);
    assert.deepEqual(restored.omitted(), bootstrap.omitted);
    const canonical = (rows) => [...rows].sort((a, b) => `${a.ta}|${a.tb}`.localeCompare(`${b.ta}|${b.tb}`));
    for (let i = 0; i < data.snapshots.length; i++) {
      assert.deepEqual(canonical(restored.forecast(i)), canonical(engine.forecast(i)), `forecast ${i}`);
    }
    const m = bootstrap.result.find((m) => m.seq_b != null);
    assert.deepEqual(restored.hold(m.tb, m.seq_b, 60, 0), engine.hold(m.tb, m.seq_b, 60, 0));
  } finally { restoredDb.free(); }
});

test('an outcome stays unknown while any walking route between the two trains has no recorded truth', () => {
  engine.apply(0);
  const rows = engine.resolved();
  // the red team's case: one Government Center route has truth, another timetable route does not
  const m = rows.find((r) => r.ta === '77744802' && r.tb === '77745525');
  assert.equal(m.outcome, 'unknown');
  // the demo's story still came true: every route between those two trains was observed
  engine.apply(3);
  const gb = engine.resolved().find((r) => r.connect === 'CR-Greenbush' && r.short_by === 3);
  assert.equal(gb.outcome, 'came true');
  engine.apply(0);
});

test('a hold always counts the warning it was opened from, including riders already walking', () => {
  engine.apply(0);
  const w = missedConnections(engine.missed()).find((r) => r.ta === '78878788' && r.tb === '77745525');
  assert.ok(w.ra < data.snapshots[0].ts, 'the feeder arrived before the forecast: its riders are already walking');
  const h = engine.hold(w.tb, w.seq_b, 120, 0);
  assert.ok(h.saved.some((x) => x.ta === w.ta && x.tb === w.tb), 'a two-minute hold makes the opened warning feasible and counts it');
});
