// Runs the exact queries the browser runs, on the same demo payload, in Node (Relate WASM).
// `npm test` from web/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import init, { RelateDb } from '@relate/relate-wasm';
import { buildStore, cascade, hybrid, missedConnections } from '../src/engine.js';

const data = JSON.parse(readFileSync(new URL('../public/demo.json', import.meta.url), 'utf8'));
await init({ module_or_path: readFileSync(new URL('../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
const db = new RelateDb();
const info = buildStore(db, data);

test('the store holds every stop and reports the Relate version', () => {
  assert.equal(info.stops, data.stops.length);
  assert.match(String(info.version), /^1\.5/);
});

test('cascade: every row connects on the timetable but is missed on the live feed', () => {
  const rows = cascade(db);
  assert.ok(rows.length > 0, 'expected missed connections in the captured window');
  for (const r of rows) {
    assert.ok(r.sd >= r.sa + r.walk, `${r.ta}->${r.tb} should connect on the timetable`);
    assert.ok(r.rd < r.ra + r.walk, `${r.ta}->${r.tb} should be missed live`);
    assert.equal(r.short_by, r.ra + r.walk - r.rd);
    assert.notEqual(r.feeder, r.connect);
    assert.ok(r.ta && r.tb && r.at && r.dest);
  }
});

test('cascade: a connection counts as missed only if every walking route between the two trains misses', () => {
  // same rule as the benchmark (eval/benchlib.py): if any route still works live, the rider makes it
  const ev = new Map(data.trips.map((r) => [`${r.trip}|${r.stop}`, r]));
  const stopsOf = new Map();
  for (const r of data.trips) { if (!stopsOf.has(r.trip)) stopsOf.set(r.trip, []); stopsOf.get(r.trip).push(r.stop); }
  const rows = cascade(db);
  assert.ok(rows.length > 0);
  for (const { ta, tb } of rows) {
    for (const x of data.transfers) {
      if (!stopsOf.get(ta)?.includes(x.a) || !stopsOf.get(tb)?.includes(x.b)) continue;
      const A = ev.get(`${ta}|${x.a}`), Bv = ev.get(`${tb}|${x.b}`);
      if (A.ra == null || Bv.rd == null) continue;
      assert.ok(Bv.rd < A.ra + x.min_time, `${ta}->${tb} can still be made via ${x.a}->${x.b}`);
    }
  }
});

test('missedConnections: one entry per (feeder trip, connecting trip), keeping the closest call', () => {
  const rows = cascade(db);
  const pairs = missedConnections(rows);
  assert.equal(pairs.length, new Set(rows.map((r) => `${r.ta}|${r.tb}`)).size);
  for (const p of pairs) {
    const same = rows.filter((r) => r.ta === p.ta && r.tb === p.tb);
    assert.equal(p.short_by, Math.min(...same.map((r) => r.short_by)));
  }
  for (let i = 1; i < pairs.length; i++) assert.ok(pairs[i - 1].ra <= pairs[i].ra, 'sorted by when you arrive');
});

test('hybrid: filtered vector SEARCH returns only alerts that touch the subway, ranked, with their corridor', () => {
  const chip = data.chips.find((c) => c.label.startsWith('which lines'));
  const res = hybrid(db, chip.emb);
  assert.equal(res.length, 4);
  const subway = new Set(data.alerts.filter((a) => a.stops.length).map((a) => a.id));
  for (const a of res) assert.ok(subway.has(a.id), `${a.id} is not a subway alert`);
  for (let i = 1; i < res.length; i++) assert.ok(res[i - 1].score >= res[i].score);
  for (const a of res) assert.ok(a.stations.length > 0, 'every subway alert names at least one station');
  const reach = res.find((a) => a.links.length > 0);
  assert.ok(reach, 'the graph hop reaches trains on other lines through a TRANSFER');
  for (const [station, line] of reach.links) assert.ok(station && line);
  assert.ok(reach.trains >= new Set(reach.links.map(([, l]) => l)).size);
});

test('hybrid: the graph hop counts spillover onto other lines, not the line already disrupted', () => {
  const chip = data.chips.find((c) => c.label.startsWith('which lines'));
  const blue = hybrid(db, chip.emb).find((a) => a.header.startsWith('Blue Line'));
  assert.ok(blue, 'the Blue Line shutdown is among the matches');
  const lines = new Set(blue.links.map(([, l]) => l));
  assert.ok(lines.has('Orange'), 'it spills onto the Orange Line at State');
  assert.ok(!lines.has('Blue'), 'the Blue Line itself is not spillover');
});
