import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import init, { RelateDb } from '@relate/relate-wasm';
import { createEngine, missedConnections, q } from '../src/engine.js';
import { warningHistory } from '../src/presentation.js';
import { createLiveCache } from '../src/live.js';
globalThis.document = { createElement: () => ({ getContext: () => ({ measureText: (s) => ({ width: s.length * 7 }) }) }) };
const { Board } = await import('../src/board.js');
import { assertReadOnly } from '../src/read-only.js';
import { legacyOutcome } from './legacy-outcome.mjs';
import { loadQueries } from './queries.mjs';
await init({ module_or_path: readFileSync(new URL('../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
const Q = loadQueries();
const demo = JSON.parse(readFileSync(new URL('../public/demo.json', import.meta.url)));
const small = () => ({
  meta: {}, lines: { A: { name: 'A' }, B: { name: 'B' } },
  stations: [{ id: 'hub', name: 'Hub' }, { id: 'end', name: 'End' }],
  stops: [{ id: 'f', name: 'Hub', station: 'hub', lines: ['A'] },
    { id: 'c', name: 'Hub', station: 'hub', lines: ['B'] },
    { id: 'z', name: 'End', station: 'end', lines: ['B'] }],
  transfers: [{ a: 'f', b: 'c', min_time: 60 }],
  trips: [{ id: 'feeder', line: 'A', headsign: 'Hub', mid: 0, events: [['f', 1, 100, 100]] },
    { id: 'connect', line: 'B', headsign: 'End', mid: 0, events: [['c', 1, 170, 170], ['z', 2, 250, null]] },
    { id: 'later', line: 'B', headsign: 'End', mid: 0, events: [['c', 1, 300, 300], ['z', 2, 400, null]] }],
  alerts: [], truth: {}, snapshots: [{ ts: 0, live: { feeder: [['f', 200, 200]], connect: [['c', 170, null], ['z', 250, null]], later: [['c', 300, 300]] } }],
});
function graph(d, queries = Q, wrap = (db) => db) {
  const db = new RelateDb(false, 'hybrid-search'), e = createEngine(wrap(db), queries);
  e.build(d); e.apply(0);
  return { db, e };
}

test('no prediction: timetable connector is visible only in app mode and holds can save it', () => {
  const { db, e } = graph(small());
  try {
    const rows = missedConnections(e.missed());
    assert.equal(rows.length, 1);
    assert.equal(rows[0].tb, 'connect');
    assert.equal(rows[0].predicted, false);
    assert.equal(rows[0].rd, 170);
    assert.deepEqual(e.missed(true), []);
    assert.equal(e.hold('connect', 1, 120).saved.length, 1);
  } finally { db.free(); }
});

test('next chance uses a timetable-only train without inventing live predictions', () => {
  const d = small();
  d.trips.find((t) => t.id === 'later').timetable_only = true;
  delete d.snapshots[0].live.later;
  const { db, e } = graph(d);
  try {
    for (let k = 0; k < 2; k++) {
      e.apply(0);
      const [miss] = missedConnections(e.missed());
      assert.equal(miss.next.trip, 'later');
      assert.equal(miss.next.dep, 300);
      assert.equal(miss.next.live, false);
      assert.deepEqual(q(db, "MATCH (:Trip {id:'later'})-[e:STOPS_AT]->() RETURN e.ra AS ra, e.rd AS rd"),
        [{ ra: null, rd: null }, { ra: null, rd: null }]);
    }
  } finally { db.free(); }
});

test('timetable fallback requires the actual origin, with no fixed sequence number', () => {
  const d = small();
  const c = d.trips.find((t) => t.id === 'connect');
  c.events[0][1] = 40; c.events[1][1] = 50;
  let g = graph(d);
  try { assert.equal(g.e.missed().length, 1); } finally { g.db.free(); }
  d.stops.push({ id: 'origin', name: 'End', station: 'end', lines: ['B'] });
  c.events.unshift(['origin', 10, 50, 50]);
  g = graph(d);
  try { assert.deepEqual(g.e.missed(), []); } finally { g.db.free(); }
});

test('the app excludes feeders over 900 seconds late, keeping the boundary and benchmark', () => {
  const d = small();
  d.snapshots[0].live.connect[0][2] = 170;
  for (const delay of [900, 901]) {
    d.snapshots[0].live.feeder[0][1] = 100 + delay;
    const { db, e } = graph(d);
    try {
      assert.equal(e.missed().length, delay === 900 ? 1 : 0);
      assert.ok(e.missed(true).some((m) => m.tb === 'connect'));
    } finally { db.free(); }
  }
});

test('hold shifts terminal arrivals and downstream departures, with guaranteed restoration on failure', () => {
  const { db, e } = graph(small());
  try {
    q(db, Q.hold, { tb: 'connect', seq: 1, hold: 60 });
    const terminal = q(db, "MATCH (:Trip {id:'connect'})-[e:STOPS_AT]->(:Stop {id:'z'}) RETURN e.ra AS ra, e.rd AS rd")[0];
    assert.deepEqual(terminal, { ra: 310, rd: null });
    e.apply(0);
  } finally { db.free(); }
  const g = graph(small(), Q, (db) => ({ execute(text, params) {
    const result = db.execute(text, params);
    if (text === Q.hold.trim()) throw new Error('simulated hold failure after mutation');
    return result;
  } }));
  try {
    const before = g.e.missed();
    const times = () => q(g.db, 'MATCH (t:Trip)-[e:STOPS_AT]->(s:Stop) RETURN t.id AS t, s.id AS s, e.seq AS seq, e.ra AS ra, e.rd AS rd ORDER BY t, s, seq');
    const originalTimes = times();
    assert.throws(() => g.e.hold('connect', 1, 60), /simulated hold/);
    assert.equal(g.e.snapshot, 0);
    assert.deepEqual(g.e.missed(), before);
    assert.deepEqual(times(), originalTimes, 'graph times restored after a failed hold');
  } finally { g.db.free(); }
});

test('graph outcomes match an independent every-route computation for every recorded forecast', () => {
  const { db, e } = graph(demo);
  try {
    for (let k = 0; k < demo.snapshots.length; k++) {
      e.apply(k);
      for (const m of e.resolved()) {
        const old = legacyOutcome(demo, m);
        if (m.outcome === 'disputed') old.outcome = 'disputed';
        const fields = ['outcome', 'final', 'resolveAt', 'truthSource'];
        assert.deepEqual(Object.fromEntries(fields.map((k) => [k, m[k]])), Object.fromEntries(fields.map((k) => [k, old[k]])));
      }
    }
  } finally { db.free(); }
});

test('graph outcomes prefer observed times only when both exist, and keep unknown truth unknown', () => {
  const d = small(); d.meta.observed_truth = true;
  d.truth = { 'feeder|f': [200, 200, 100, 100], 'connect|c': [170, 170, 180, 180] };
  const { db, e } = graph(d);
  try {
    assert.equal(e.outcome('feeder', 'connect').outcome, 'false alarm');
    assert.equal(e.outcome('feeder', 'connect').truthSource, 'observed from vehicle positions');
    q(db, "MATCH (:Trip {id:'connect'})-[e:TRUTH_AT]->(:Stop {id:'c'}) SET e.od = null");
    assert.equal(e.outcome('feeder', 'connect').outcome, 'came true');
    q(db, "MATCH (:Trip {id:'connect'})-[e:TRUTH_AT]->(:Stop {id:'c'}) SET e.fd = null");
    assert.equal(e.outcome('feeder', 'connect').outcome, 'unknown');
  } finally { db.free(); }
});

test('truth on a platform absent from the timetable can settle the outcome', () => {
  const d = small(); d.meta.observed_truth = true;
  d.stops.push({ id: 'other', name: 'Hub', station: 'hub', lines: ['B'] });
  d.transfers.push({ a: 'f', b: 'other', min_time: 60 });
  d.truth = { 'feeder|f': [200, 200, 200, 200], 'connect|c': [170, 170, 170, 170],
    'connect|other': [300, 300, null, null] };
  const { db, e } = graph(d);
  try {
    const result = e.outcome('feeder', 'connect');
    assert.equal(result.outcome, 'false alarm');
    assert.equal(result.truthSource, "the feed's final prediction for both trains");
    const expected = legacyOutcome(d, { ta: 'feeder', tb: 'connect' });
    assert.deepEqual(result.final, expected.final);
  } finally { db.free(); }
});

test('equal timetable departures to one destination have a deterministic first train', () => {
  const d = small(), c = structuredClone(d.trips.find((t) => t.id === 'connect'));
  c.id = 'connect-tie'; d.trips.push(c);
  d.snapshots[0].live[c.id] = structuredClone(d.snapshots[0].live.connect);
  const { db, e } = graph(d);
  try {
    assert.deepEqual(missedConnections(e.missed()).map((m) => m.tb), ['connect']);
    assert.equal(e.missed(true).length, 0);
  } finally { db.free(); }
});

test('read-only parsing handles quoted comment markers, comments, subqueries and procedures', () => {
  const attacks = [
    `RETURN '// harmless' AS x; CREATE (:X)`,
    `WITH '// string' AS x\nCREATE (:X) RETURN x`,
    `/* safe */ CALL db.createLabel('X')`,
    `CALL { CREATE (:X) RETURN 1 AS n } RETURN n`,
    `MATCH (n) /* comment */ SET n.x = 1`,
    `CALL \`db\`.\`createLabel\`('X')`,
    `CALL dbms.setConfigValue('x', 'y')`,
    `CREATE INDEX x FOR (n:X) ON (n.x)`,
    `RETURN 1; /* comment */ DELETE n`,
  ];
  for (const query of attacks) assert.throws(() => assertReadOnly(query), /read-only/);
  const { db, e } = graph(small());
  try {
    for (const query of ["RETURN 'CREATE // SET' AS value", '/* DELETE */ RETURN 1 AS n', 'RETURN "/*" AS value', 'CALL dbms.components()', 'RETURN {set: 1, create: 2} AS values']) assert.doesNotThrow(() => e.read(query));
    assert.equal(q(db, 'MATCH (n) RETURN count(n) AS n')[0].n, 10);
  } finally { db.free(); }
});

test('cached live results are available immediately without fetching', () => {
  const cache = createLiveCache(), response = { result: [{ ta: 'a', tb: 'b' }], stats: { trips: 2 } };
  cache.result = response;
  cache.lastFetch = 100000;
  let shown;
  cache.showCached((r) => { shown = r; });
  assert.equal(shown, response, 'render immediately on re-entry');
  assert.equal(cache.refreshDelay(110000), 20000, 'wait only for the refresh');
  assert.equal(cache.refreshDelay(140000), 0);
});

test('mini axis tick labels fit within their plot at narrow desktop and mobile widths', () => {
  const board = Object.create(Board.prototype); board.state = { mode: 'now', t: 0 };
  board.hooks = {};
  const m = { feeder: 'Red', connect: 'Orange', sa: 170, sd: 250, ra: 1000, rd: 900, walk: 60, short_by: 160, feeder_to: 'A', connect_to: 'B', at: 'Hub', dest: 'Hub' };
  for (const width of [367, 390, 414]) {
    const html = board.proof(m, width), W = +html.match(/--plot:(\d+)px/)[1];
    for (const tick of html.matchAll(/<span style="left:([\d.]+)px">([^<]+)<\/span>/g)) {
      const half = tick[2].length * 3.5;
      assert.ok(+tick[1] - half >= 0 && +tick[1] + half <= W);
    }
  }
});

test('headline cost count uses the same twenty minute window and a ten minute threshold', async () => {
  const { headlineCounts } = await import('../src/presentation.js');
  // the cost is the gap between the two clock times on screen: 0:01 to 0:11 is 10 minutes, 0:02 to 0:11 is 9
  assert.deepEqual(headlineCounts([
    { rd: 100, next: { dep: 700 } }, { rd: 120, next: { dep: 719 } },
    { rd: 1300, next: { dep: 2000 } }, { rd: 300, next: null },
  ], 0), { count: 3, costly: 1 });
});

test('a late feeder warns only about the first timetable train across reachable platforms', () => {
  const d = small();
  d.snapshots[0].live.feeder[0][1] = 400;
  d.snapshots[0].live.connect[0][2] = 170;
  d.stops.push({ id: 'other', name: 'Hub', station: 'hub', lines: ['B'] });
  d.transfers.push({ a: 'f', b: 'other', min_time: 50 });
  d.trips.push({ id: 'first', line: 'B', headsign: 'End', mid: 0,
    events: [['other', 1, 165, 165], ['z', 2, 240, null]] });
  d.snapshots[0].live.first = [['other', 165, 165], ['z', 240, null]];
  const { db, e } = graph(d);
  try {
    assert.deepEqual(missedConnections(e.missed()).map((m) => m.tb), ['first']);
    assert.ok(missedConnections(e.missed(true)).length > 1);
  } finally { db.free(); }
});

test('hold recount evaluates a fixed cohort by best-route feasibility', () => {
  const { db, e } = graph(demo);
  try {
    const at = demo.snapshots[0].ts;
    const m = missedConnections(e.missed()).find((r) => r.ra >= at && r.short_by < 60);
    const pairs = q(db, Q.hold_cohort, { held: m.tb, at });
    const before = q(db, Q.hold_feasibility, { pairs });
    const actual = e.hold(m.tb, m.seq_b, 60);
    q(db, Q.hold, { tb: m.tb, seq: m.seq_b, hold: 60 });
    const after = q(db, Q.hold_feasibility, { pairs });
    const key = (m) => `${m.ta}|${m.tb}`;
    const was = new Map(before.map((m) => [key(m), m]));
    assert.equal(actual.cohort, before.length);
    assert.equal(actual.before, before.filter((m) => m.short_by > 0).length);
    assert.equal(actual.after, after.filter((m) => m.short_by > 0).length);
    assert.deepEqual(actual.saved.map(key).sort(), after.filter((m) => was.get(key(m)).short_by > 0 && m.short_by <= 0).map(key).sort());
    assert.deepEqual(actual.broken.map(key).sort(), after.filter((m) => was.get(key(m)).short_by <= 0 && m.short_by > 0).map(key).sort());
    e.apply(0);
  } finally { db.free(); }
});

test('holding a train can break its feeder connection at an arrival-only terminal hub', () => {
  const d = small();
  d.stations.push({ id: 'beyond', name: 'Beyond' });
  d.stops.push({ id: 'out', name: 'End', station: 'end', lines: ['A'] },
    { id: 'beyond', name: 'Beyond', station: 'beyond', lines: ['A'] });
  d.transfers.push({ a: 'z', b: 'out', min_time: 20 });
  d.trips.push({ id: 'depart', line: 'A', headsign: 'Beyond', mid: 0,
    events: [['out', 1, 280, 280], ['beyond', 2, 500, null]] });
  d.snapshots[0].live.depart = [['out', 280, 280]];
  const { db, e } = graph(d);
  try {
    const result = e.hold('connect', 1, 60);
    assert.ok(result.broken.some((m) => m.ta === 'connect' && m.tb === 'depart' && m.at === 'End'));
    assert.equal(e.snapshot, 0);
    assert.equal(e.missed().some((m) => m.ta === 'connect' && m.tb === 'depart'), false);
  } finally { db.free(); }
});

test('the fixed cohort restricts the hold query before the event joins', () => {
  const queries = [];
  const { db, e } = graph(small(), Q, (db) => ({ execute(text, params) {
    if (text.includes('[p:PLANS]')) queries.push({ text, params: JSON.parse(params) });
    return db.execute(text, params);
  } }));
  try {
    e.missed();
    queries.length = 0;
    const out = e.hold('connect', 1, 120);
    assert.equal(queries.length, 1, 'the cached baseline needs no full recount');
    assert.equal(queries[0].params.held, 'connect');
    assert.ok(queries[0].text.indexOf('ta.id = $held') < queries[0].text.indexOf('MATCH (ta)-[a:STOPS_AT]'), 'Relate filters the held trip before the connecting-event join');
    assert.equal(out.after, out.before - out.saved.length + out.broken.length);
  } finally { db.free(); }
});

test('graph plans keep earlier trains as blockers before line and journey filters', () => {
  const legacy = readFileSync(new URL('./fixtures/legacy-missed.cypher', import.meta.url), 'utf8');
  for (const line of ['A', 'B']) {
    const d = small();
    // A same-line train, or a train with no downstream station, still blocks a later departure.
    d.trips.push({ id: 'blocker', line, headsign: 'End', mid: 0, events: [['c', 1, 165, 165]] });
    const { db, e } = graph(d);
    try {
      assert.deepEqual(e.missed(), q(db, legacy, { all: false }));
      assert.deepEqual(e.missed(), []);
      assert.equal(q(db, 'MATCH (:Trip {id: "feeder"})-[p:PLANS]->() RETURN count(p) AS n')[0].n, 0);
    } finally { db.free(); }
  }
});

test('graph plans preserve duplicate event and transfer multiplicity and null headsigns', () => {
  const legacy = readFileSync(new URL('./fixtures/legacy-missed.cypher', import.meta.url), 'utf8');
  const d = small();
  d.transfers.push({ ...d.transfers[0] });
  d.trips[0].events.push([...d.trips[0].events[0]]);
  d.trips[1].events.push([...d.trips[1].events[0]]);
  for (const t of d.trips) t.headsign = null;
  d.snapshots[0].live.later[0][2] = 170;
  const { db, e } = graph(d);
  try {
    const canonical = (rows) => rows.map((r) => JSON.stringify(r)).sort();
    assert.deepEqual(canonical(e.missed()), canonical(q(db, legacy, { all: false })));
    assert.equal(e.missed().length, 12, 'eight duplicate connector paths and four later-train paths');
    assert.equal(q(db, 'MATCH ()-[p:PLANS]->() RETURN count(p) AS n')[0].n, 2, 'one plan per immutable key');
  } finally { db.free(); }
});

test('every shipped query starter passes the read guard and returns rows', async () => {
  const { STARTERS } = await import('../src/starters.js');
  const { db, e } = graph(demo);
  try {
    for (const [label, query] of STARTERS) assert.ok(e.read(query(Q)).length > 0, label);
    assert.doesNotThrow(() => e.read('MATCH (stop:Stop) RETURN stop LIMIT 1'));
    assert.doesNotThrow(() => e.read("MATCH (stop:Stop) RETURN coalesce(stop.name, 'none') AS stop LIMIT 1"));
    assert.doesNotThrow(() => e.read('MATCH (stop:Stop) RETURN 1 AS value, stop LIMIT 1'));
    assert.doesNotThrow(() => e.read('MATCH (s:Stop)-[set:TRANSFER]->(d:Stop) RETURN set LIMIT 1'));
    assert.throws(() => e.read('MATCH (set:Stop) SET set.x = 1 RETURN set'), /read-only/);
  } finally { db.free(); }
});

test('holding a late feeder past the display limit or horizon never creates a save', () => {
  for (const live of [false, true]) {
    for (const arrival of [990, 3590]) {
      const d = small();
      d.trips[0].events[0][2] = arrival - 890;
      d.trips[1].events[0][2] = arrival - 830;
      d.trips[1].events[0][3] = arrival - 820;
      d.snapshots[0].live.feeder[0][1] = arrival;
      d.snapshots[0].live.connect[0][2] = arrival - 820;
      d.stops.push({ id: 'up', name: 'End', station: 'end', lines: ['A'] });
      d.trips[0].events.unshift(['up', 0, 0, 0]);
      d.snapshots[0].live.feeder.unshift(['up', 50, 50]);
      const db = new RelateDb(false, 'hybrid-search'), e = createEngine(db, Q);
      try {
        e.build(d, { live }); e.apply(0);
        const pairs = q(db, Q.hold_cohort, { held: 'feeder', at: 0 });
        assert.ok(pairs.some((p) => p.ta === 'feeder' && p.tb === 'connect'));
        const r = e.hold('feeder', 0, 60);
        assert.equal(r.saved.length, 0);
        assert.equal(r.before, r.after);
        const baseline = q(db, Q.hold_feasibility, { pairs }).find((p) => p.tb === 'connect');
        assert.equal(baseline.short_by, 880);
        q(db, Q.hold, { tb: 'feeder', seq: 0, hold: 60 });
        const shifted = q(db, Q.hold_feasibility, { pairs }).find((p) => p.tb === 'connect');
        assert.equal(shifted.short_by, 940);
        assert.deepEqual(e.missed(false, 'feeder'), [], 'the display disappearance still is not a save');
      } finally { db.free(); }
    }
  }
});

test('the North Station to Rockport deciding departure is disputed with both times and origin provenance', () => {
  const { db, e } = graph(demo);
  try {
    const row = e.resolved().find((m) => m.at === 'North Station' && m.connect_to === 'Rockport' && m.outcome === 'disputed');
    assert.ok(row, 'flagship warning is disputed');
    assert.equal(row.dispute.fd - row.dispute.od, 572);
    assert.equal(row.dispute.origin, true);
    const b = Object.create(Board.prototype); b.state = { mode: 'live', t: row.resolveAt }; b.hooks = {};
    const html = b.proof(row, 348);
    assert.match(html, /8:56:58 AM/);
    assert.match(html, /9:06:30 AM/);
    assert.match(html, /first stop are especially unreliable/);
    assert.match(b.row(row, 'past'), /Disputed/);
  } finally { db.free(); }
});

test('dispute threshold is strictly above 120 seconds for either deciding event', () => {
  const d = small(); d.meta.observed_truth = true;
  for (const delta of [120, 121]) {
    for (const event of ['arrival', 'departure']) {
      d.truth = { 'feeder|f': [200, 200, event === 'arrival' ? 200 + delta : 200, null],
        'connect|c': [170, 170, null, event === 'departure' ? 170 + delta : 170] };
      const { db, e } = graph(d);
      try { assert.equal(e.outcome('feeder', 'connect').outcome === 'disputed', delta > 120); }
      finally { db.free(); }
    }
  }
});

test('all weekday alert examples run, and the first example follows another line to trains in the hour', async () => {
  const { orderedChips } = await import('../src/search.js');
  const { db, e } = graph(demo);
  try {
    const chips = orderedChips(demo.chips);
    for (const chip of chips) assert.ok(e.hybrid(chip.emb, chip.label, demo.meta.at).length, chip.label);
    const first = e.hybrid(chips[0].emb, chips[0].label, demo.meta.at)[0];
    assert.equal(first.id, '1038229');
    assert.ok(first.links.length && first.trains > 0);
    assert.equal(first.connected, true);
    const typed = e.words('elevator at Back Bay', demo.meta.at);
    assert.ok(typed[0].connected, 'a named transfer station also uses graph reranking');
    assert.ok(typed.every((r) => /elevator/i.test(r.header)));
    const linked = q(db, `MATCH (a:Alert)-[:AFFECTS]->(:Stop)-[:AT]->(:Station {name:'Back Bay'}) RETURN DISTINCT a.id AS id`).map((r) => r.id);
    assert.ok(typed.every((r) => linked.includes(r.id)));
    assert.deepEqual(e.words('unfindablewordxyz at Back Bay', demo.meta.at), []);
    assert.ok(e.words('Back Bay', demo.meta.at).length);
    assert.deepEqual(e.stations('elevator at Back Bay').map((s) => s.name), ['Back Bay']);
  } finally { db.free(); }
});

test('holds preserve missing downstream departure predictions', () => {
  const { db, e } = graph(small());
  try {
    q(db, Q.hold, { tb: 'connect', seq: 1, hold: 60 });
    assert.equal(q(db, "MATCH (:Trip {id:'connect'})-[e:STOPS_AT]->(:Stop {id:'z'}) RETURN e.rd AS rd")[0].rd, null);
  } finally { db.free(); }
});

test('hold feasibility uses the best walking route, including an initially feasible pair', () => {
  const d = small();
  d.stops.push({ id: 'up', name: 'End', station: 'end', lines: ['A'] },
    { id: 'other', name: 'Hub', station: 'hub', lines: ['B'] });
  d.transfers.push({ a: 'f', b: 'other', min_time: 60 });
  d.trips[0].events.unshift(['up', 0, 0, 0]);
  d.snapshots[0].live.feeder.unshift(['up', 50, 50]);
  d.trips[1].events[1][1] = 3;
  d.trips[1].events.splice(1, 0, ['other', 2, 220, 220]);
  d.snapshots[0].live.connect.push(['other', 310, 310]);
  const { db, e } = graph(d);
  try {
    assert.deepEqual(e.missed(), [], 'the alternate walk makes the baseline pair feasible');
    const r = e.hold('feeder', 0, 60);
    assert.equal(r.before, 0);
    assert.equal(r.after, 1);
    assert.deepEqual(r.broken.map((m) => [m.ta, m.tb, m.short_by]), [['feeder', 'connect', 10]]);
  } finally { db.free(); }
});

test('arrival plus walk exactly at departure is a saved feasible connection', () => {
  const { db, e } = graph(small());
  try {
    const r = e.hold('connect', 1, 90);
    assert.equal(r.saved.length, 1);
    assert.equal(r.saved[0].short_by, 0);
  } finally { db.free(); }
});

test('excluded warnings count the fifteen-minute feeder boundary without changing the board rule', () => {
  for (const delay of [900, 901]) {
    const d = small(); d.snapshots[0].live.feeder[0][1] = d.trips[0].events[0][2] + delay;
    const { db, e } = graph(d);
    try {
      assert.equal(missedConnections(e.missed()).length, delay === 900 ? 1 : 0);
      assert.equal(e.omitted().length, delay === 901 ? 1 : 0);
    } finally { db.free(); }
  }
});

test('every-route misses wait for the last route evidence, while one feasible route may resolve early', () => {
  const d = small();
  d.stops.push({ id: 'other', name: 'Hub', station: 'hub', lines: ['B'] });
  d.trips[1].events.push(['other', 3, 500, 500]);
  d.transfers.push({ a: 'f', b: 'other', min_time: 500 });
  // Best margin is the early route: 170 - 200 - 60 = -90, late route = -200.
  d.truth = { 'feeder|f': [200, 200, null, null], 'connect|c': [170, 170, null, null],
    'connect|other': [500, 500, null, null] };
  let g = graph(d);
  try {
    const r = g.e.outcome('feeder', 'connect');
    assert.equal(r.outcome, 'came true'); assert.equal(r.resolveAt, 500);
    const { outcome } = warningHistory([{ ts: 0 }], [[{ ...r, ta: 'feeder', tb: 'connect', ra: 200 }]], 300)[0];
    assert.equal(outcome, 'pending');
  } finally { g.db.free(); }
  d.truth['connect|c'] = [270, 270, null, null];
  g = graph(d);
  try {
    const r = g.e.outcome('feeder', 'connect');
    assert.equal(r.outcome, 'false alarm'); assert.equal(r.resolveAt, 270);
  } finally { g.db.free(); }
});

test('a pair still shown through another planned route is not counted as left out', () => {
  const d = small();
  d.stops.push({ id: 'f2', name: 'Hub', station: 'hub', lines: ['A'] });
  d.trips[0].events.push(['f2', 2, 100, 100]);
  d.transfers.push({ a: 'f2', b: 'c', min_time: 60 });
  d.snapshots[0].live.feeder.push(['f2', 1001, 1001]);
  const { db, e } = graph(d);
  try {
    assert.equal(missedConnections(e.missed()).length, 1);
    assert.equal(e.omitted().length, 0);
  } finally { db.free(); }
});

test('outcome coverage is per platform walk: an unobserved second walk in the same station keeps it unknown', () => {
  const d = small(); d.meta.observed_truth = true;
  // the feeder calls at two platforms of the same station, each with a walk to the connecting train
  d.stops.push({ id: 'f2', name: 'Hub', station: 'hub', lines: ['A'] });
  d.transfers.push({ a: 'f2', b: 'c', min_time: 60 });
  d.trips[0].events.push(['f2', 2, 110, 110]);
  d.truth = { 'feeder|f': [200, 200, 200, 200], 'connect|c': [170, 170, 170, 170] };
  const { db, e } = graph(d);
  try {
    assert.equal(e.outcome('feeder', 'connect').outcome, 'unknown', 'the walk from f2 has no recorded arrival');
    // recorded on the other platform instead (a track change): the timetable walk did not happen, so it is settled
    d.truth = { 'feeder|f': [200, 200, 200, 200], 'connect|c': [170, 170, 170, 170] };
  } finally { db.free(); }
  const moved = small(); moved.meta.observed_truth = true;
  moved.stops.push({ id: 'c2', name: 'Hub', station: 'hub', lines: ['B'] });
  moved.truth = { 'feeder|f': [200, 200, 200, 200], 'connect|c2': [170, 170, 170, 170] };
  const g = graph(moved);
  try {
    assert.notEqual(g.e.outcome('feeder', 'connect').outcome, 'came true', 'without a recorded route nothing is confirmed');
  } finally { g.db.free(); }
});
