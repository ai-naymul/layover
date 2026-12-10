import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import init, { RelateDb } from '@relate/relate-wasm';
import { buildLivePayload, bostonMidnight, fetchLive } from '../src/live.js';
import { createEngine, missedConnections, q } from '../src/engine.js';
import { loadQueries } from './queries.mjs';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const demo = read('../public/demo.json');
const red = read('./fixtures/predictions.json'), commuter = read('./fixtures/commuter.json');
const predictions = { data: [...red.data, ...commuter.data], included: [...red.included, ...commuter.included] };
const alerts = read('./fixtures/alerts.json');
const now = Date.parse('2026-12-09T09:30:00-05:00') / 1000;
const payload = buildLivePayload(demo, predictions, alerts, now);
const relationship = (r, k) => r.relationships[k]?.data?.id;

test('live API fixtures become trips, stop events and one absolute-time snapshot', () => {
  assert.ok(payload.trips.some((t) => t.line === 'Red'));
  assert.ok(payload.trips.some((t) => t.line === 'CR-Fitchburg'));
  assert.equal(payload.snapshots.length, 1);
  assert.equal(payload.snapshots[0].ts, now);
  const p = predictions.data.find((p) => p.attributes.arrival_time && payload.snapshots[0].live[relationship(p, 'trip')]);
  const tid = relationship(p, 'trip'), sid = relationship(p, 'stop');
  const live = payload.snapshots[0].live[tid].find((e) => e[0] === sid);
  assert.equal(live[1], Date.parse(p.attributes.arrival_time) / 1000);
  let checked = 0;
  for (const t of payload.trips) {
    assert.equal(typeof t.added, 'boolean');
    assert.equal(typeof t.mid, 'number');
    for (const e of t.events) {
      assert.equal(e.length, 4);
      assert.ok(demo.stops.some((s) => s.id === e[0]));
      const source = predictions.data.find((p) => relationship(p, 'trip') === t.id && p.attributes.stop_sequence === e[1]);
      const schedule = predictions.included.find((s) => s.type === 'schedule' && s.id === relationship(source, 'schedule'));
      if (e[2] != null) { assert.equal(t.mid + e[2], Date.parse(schedule.attributes.arrival_time) / 1000); checked++; }
      if (e[3] != null) assert.equal(t.mid + e[3], Date.parse(schedule.attributes.departure_time) / 1000);
    }
  }
  assert.ok(checked > 0);
});

test('Boston service midnight uses the offset at midnight, including DST and overnight service', () => {
  for (const [instant, midnight] of [
    ['2026-07-08T12:00:00-04:00', '2026-07-08T00:00:00-04:00'],
    ['2026-12-09T12:00:00-05:00', '2026-12-09T00:00:00-05:00'],
    ['2026-03-08T12:00:00-04:00', '2026-03-08T00:00:00-05:00'],
    ['2026-11-01T12:00:00-05:00', '2026-11-01T00:00:00-04:00'],
    ['2026-12-10T01:00:00-05:00', '2026-12-09T00:00:00-05:00'],
  ]) assert.equal(bostonMidnight(Date.parse(instant) / 1000), Date.parse(midnight) / 1000);
});

test('unknown commuter rail track ids map by parent station and line, others are counted and dropped', () => {
  const p = structuredClone(commuter.data[0]);
  const tid = relationship(p, 'trip');
  p.relationships.stop.data.id = 'BNT-0000-track-test';
  const unknown = structuredClone(p);
  unknown.id = 'unknown'; unknown.relationships.stop.data.id = 'unmapped-stop';
  const mapped = buildLivePayload(demo, { data: [p, unknown], included: [...commuter.included, {
    type: 'stop', id: 'BNT-0000-track-test', relationships: { parent_station: { data: { id: 'place-north' } } },
  }] }, alerts, now);
  assert.equal(mapped.stats.mappedStops, 1);
  assert.equal(mapped.stats.droppedStops, 1);
  assert.equal(mapped.stats.events, 1);
  assert.equal(mapped.trips[0].events[0][0], 'BNT-0000');
  assert.equal(mapped.snapshots[0].live[tid][0][0], 'BNT-0000');
});

test('added trips carry predictions but no timetable times', () => {
  const p = structuredClone(red.data[0]);
  p.relationships.schedule.data = null;
  const d = buildLivePayload(demo, { data: [p], included: red.included }, alerts, now);
  assert.equal(d.trips[0].added, true);
  assert.deepEqual(d.trips[0].events[0].slice(2), [null, null]);
  assert.ok(d.snapshots[0].live[d.trips[0].id].length);
});

await init({ module_or_path: readFileSync(new URL('../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
const Q = loadQueries();
test('a real live fixture graph runs missed and full-text search without vector indexes', () => {
  const db = new RelateDb(false, 'hybrid-search');
  try {
    const engine = createEngine(db, Q);
    const stats = engine.build(payload, { live: true });
    engine.apply(0);
    assert.equal(stats.trips, payload.trips.length);
    assert.equal(stats.alerts, payload.alerts.length);
    assert.ok(stats.alerts > 0);
    assert.ok(q(db, 'MATCH (a:Alert) WHERE a.embedding IS NOT NULL RETURN count(a) AS n')[0].n === 0);
    const rows = missedConnections(engine.missed());
    for (const r of rows.filter((r) => r.next)) {
      assert.equal(payload.trips.find((t) => t.id === r.next.trip).headsign, payload.trips.find((t) => t.id === r.tb).headsign);
    }
    const word = payload.alerts[0].header.split(' ').find((w) => w.length > 3);
    assert.ok(engine.words(word, now).length > 0);
  } finally { db.free(); }
});

test('the separate live engine finds destination-correct next chances and restores a hold', () => {
  // The recorded example supplies an interline miss even if the real API sample has none at capture time.
  const d = { ...demo, alerts: payload.alerts };
  const db = new RelateDb(false, 'hybrid-search');
  try {
    const engine = createEngine(db, Q);
    engine.build(d, { live: true }); engine.apply(0);
    const rows = missedConnections(engine.missed());
    assert.ok(rows.some((m) => m.next));
    const station = new Map(d.stops.map((s) => [s.id, s.station]));
    const after = (id, stop) => { const ev = d.trips.find((t) => t.id === id).events.filter((e) => e[1] != null).sort((a, b) => a[1] - b[1]);
      return ev.slice(ev.findIndex((e) => e[0] === stop) + 1).map((e) => station.get(e[0])); };
    for (const m of rows.filter((m) => m.next)) {
      const want = after(m.tb, m.stop_b);
      const n = d.trips.find((t) => t.id === m.next.trip);
      const goes = new Set(n.events.map((e) => station.get(e[0])));
      if (want.length) assert.ok(goes.has(want[0]) && goes.has(want[want.length - 1]), 'the next train reaches where the missed one was going');
      else assert.equal(n.headsign, d.trips.find((t) => t.id === m.tb).headsign);
    }
    const m = rows.find((r) => r.seq_b != null && r.ra >= d.snapshots[0].ts);
    const graph = engine.path(m, 0);
    assert.equal(graph.nodes.find((n) => n.id === graph.roles.feeder).properties.id, m.ta);
    assert.ok(graph.relationships.some((r) => r.type === 'PLANS'));
    assert.equal(graph.relationships.find((r) => r.type === 'STOPS_AT' && r.source === graph.roles.missed).properties.sd, m.sd);
    const held = engine.hold(m.tb, m.seq_b, m.short_by + 30);
    assert.ok(held.saved.some((r) => r.ta === m.ta && r.tb === m.tb));
    assert.deepEqual(missedConnections(engine.missed()), rows);
  } finally { db.free(); }
});

test('empty predictions and alerts build a valid graph with no trains', () => {
  const d = buildLivePayload(demo, { data: [] }, { data: [] }, now);
  const db = new RelateDb(false, 'hybrid-search');
  try {
    const e = createEngine(db, Q); assert.equal(e.build(d, { live: true }).trips, 0);
    e.apply(0); assert.deepEqual(e.missed(), []); assert.deepEqual(e.words('elevator', now), []);
  } finally { db.free(); }
});

test('fetchLive requests every route once plus current rail alerts, and reports failures', async () => {
  const urls = [];
  const fetcher = async (url) => { urls.push(String(url)); return { ok: true, json: async () => ({ ...(String(url).includes('/predictions') ? predictions : alerts), links: {} }) }; };
  const d = await fetchLive(demo, { fetcher, now: () => now });
  assert.equal(d.snapshots[0].ts, now);
  assert.equal(urls.length, 2);
  const u = new URL(urls[0]);
  assert.equal(u.searchParams.get('filter[route]'), Object.keys(demo.lines).join(','));
  assert.equal(u.searchParams.get('include'), 'trip,schedule,stop,stop.parent_station');
  assert.equal(new URL(urls[1]).searchParams.get('filter[datetime]'), 'NOW');
  await assert.rejects(fetchLive(demo, { fetcher: async () => ({ ok: true, json: async () => ({ data: [], links: { next: 'partial' } }) }) }), /only part/);
  await assert.rejects(fetchLive(demo, { fetcher: async () => ({ ok: false, status: 429 }) }), /request limit/);
  await assert.rejects(fetchLive(demo, { fetcher: async () => { throw new TypeError('offline'); } }), /offline/);
});

test('live alerts link station entities to the right platforms and keep the current active period', () => {
  const a = { id: 'periods', attributes: {
    header: 'Elevator out of service', effect: 'ACCESSIBILITY_ISSUE', cause: 'MAINTENANCE',
    active_period: [
      { start: new Date((now - 500) * 1000).toISOString(), end: new Date((now - 100) * 1000).toISOString() },
      { start: new Date((now - 50) * 1000).toISOString(), end: new Date((now + 50) * 1000).toISOString() },
    ], informed_entity: [{ stop: 'place-portr', route: 'CR-Fitchburg' }],
  } };
  const d = buildLivePayload(demo, { data: [] }, { data: [a] }, now);
  assert.equal(d.alerts.length, 1);
  assert.equal(d.alerts[0].active_from, now - 50);
  assert.equal(d.alerts[0].active_to, now + 50);
  assert.deepEqual(d.alerts[0].lines, ['CR-Fitchburg']);
  assert.deepEqual(new Set(d.alerts[0].stops), new Set(['FR-0034-01', 'FR-0034-02']));
  assert.equal(buildLivePayload(demo, { data: [] }, { data: [a] }, now + 51).alerts.length, 0);
});

test('query starters and the initial query fit 44 character display lines', () => {
  const source = readFileSync(new URL('../src/starters.js', import.meta.url), 'utf8').split('const STARTERS = [')[1].split('\n];')[0];
  const starters = [...source.matchAll(/\(\) => `([\s\S]*?)`/g)].map((m) => m[1]);
  assert.equal(starters.length, 3);
  const initial = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/)[1];
  for (const query of [...starters, initial]) for (const line of query.split('\n')) assert.ok(line.length <= 44, line);
});

test('network fixture retains every stop event, including surface stops outside the map', () => {
  const source = read('./fixtures/network.json');
  // Deliberately omit fixture platforms so this exercises discovery with any demo date.
  const fixtureStops = new Set(source.data.map((p) => relationship(p, 'stop')));
  const base = { ...demo, stops: demo.stops.filter((s) => !fixtureStops.has(s.id)) };
  const d = buildLivePayload(base, source, { data: [] }, now);
  console.log('Outside map stop ids by route and stop:', JSON.stringify(d.stats.outsideStops));
  assert.equal(d.stats.droppedStops, 0);
  assert.ok(d.stats.addedStops > 0);
  assert.equal(d.stats.events, source.data.filter((p) => p.attributes.arrival_time || p.attributes.departure_time).length);
  assert.ok(d.stops.length > base.stops.length);
  assert.ok(d.stations.length >= base.stations.length);
  const db = new RelateDb(false, 'hybrid-search');
  try {
    const e = createEngine(db, Q);
    e.build(d, { live: true }); e.apply(0);
    const rows = missedConnections(e.missed());
    const keys = rows.map((r) => `${r.ta}|${r.connect_to}|${r.at}`);
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(rows.length);
    const m = rows[0];
    e.hold(m.tb, m.seq_b, 60);
    e.hold(m.tb, m.seq_b, 60);
    assert.deepEqual(missedConnections(e.missed()), rows);
  } finally { db.free(); }
});
