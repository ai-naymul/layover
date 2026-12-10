// node test/performance.mjs [--legacy] [--profile]
// Real WASM and the committed weekday payload; no timing assertions in tests.
import { readFileSync } from 'node:fs';
import init, { RelateDb } from '@relate/relate-wasm';
import { createEngine, missedConnections, q } from '../src/engine.js';
import { loadQueries } from './queries.mjs';
const data = JSON.parse(readFileSync(new URL('../public/demo.json', import.meta.url)));
const Q = loadQueries(), legacy = process.argv.includes('--legacy');
const original = readFileSync(new URL('./fixtures/legacy-missed.cypher', import.meta.url), 'utf8');
if (legacy) Q.missed = original;
const time = (fn) => { const t = performance.now(); const value = fn(); return { value, ms: +(performance.now() - t).toFixed(1) }; };
const start = performance.now();
await init({ module_or_path: readFileSync(new URL('../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
const create = (db) => {
  const e = createEngine(db, Q);
  if (legacy) e.resolved = () => missedConnections(e.missed()).map((m) => ({ ...m, ...e.outcome(m.ta, m.tb) }));
  return e;
};
let db = new RelateDb(false, 'hybrid-search'), engine = create(db);
const build = time(() => engine.build(data));
const first = time(() => { engine.apply(0); return engine.resolved(); });
console.log(JSON.stringify({ mode: legacy ? 'original' : 'optimized', build: build.ms,
  first: first.ms, opening: +(performance.now() - start).toFixed(1) }));
const warning = first.value.find((r) => r.seq_b != null && r.ra >= data.snapshots[0].ts && r.short_by > 0 && r.short_by < 55);
db.free();
// A fresh graph keeps all seven missed() measurements uncached.
db = new RelateDb(false, 'hybrid-search'); engine = create(db);
engine.build(data); engine.apply(0);
const missedTimes = [], forecastTimes = [];
const missed = engine.missed;
engine.missed = (...args) => {
  const result = time(() => missed(...args));
  missedTimes.push(result.ms);
  return result.value;
};
const background = time(() => data.snapshots.forEach((_, i) => forecastTimes.push(time(() => engine.forecast(i)).ms)));
console.log(JSON.stringify({ missed: missedTimes, forecasts: forecastTimes, sevenForecasts: background.ms,
  remainingSix: +(background.ms - forecastTimes[0]).toFixed(1) }));
engine.apply(data.snapshots.length - 1);
// Reproduce the original hold exactly: a full baseline and a late restriction.
function oldHold(m) {
  const back = engine.snapshot;
  try {
    engine.apply(0);
    const at = data.snapshots[0].ts, inHour = (r) => r.ra >= at && r.ra <= at + 3600;
    const before = missedConnections(q(db, original, { all: false })).filter(inHour);
    q(db, Q.hold, { tb: m.tb, seq: m.seq_b, hold: 60 });
    const restricted = original.replace('WHERE la <> lb', 'WHERE (ta.id = $affected OR tb.id = $affected) AND la <> lb');
    const after = [...before.filter((r) => r.ta !== m.tb && r.tb !== m.tb),
      ...missedConnections(q(db, restricted, { all: false, affected: m.tb })).filter(inHour)];
    const key = (r) => `${r.ta}|${r.tb}`, was = new Set(before.map(key)), now = new Set(after.map(key));
    return { before: before.length, after: after.length, saved: before.filter((r) => !now.has(key(r))).length,
      broken: after.filter((r) => !was.has(key(r))).length };
  } finally { engine.apply(back); }
}
const hold = time(() => legacy ? oldHold(warning) : engine.hold(warning.tb, warning.seq_b, 60, 0));
const totals = hold.value;
console.log(JSON.stringify({ hold: hold.ms, before: totals.before, after: totals.after,
  saved: typeof totals.saved === 'number' ? totals.saved : totals.saved.length,
  broken: typeof totals.broken === 'number' ? totals.broken : totals.broken.length }));

if (!legacy) {
  engine.apply(0);
  const current = time(() => engine.hold(warning.tb, warning.seq_b, 60));
  const degree = new Map();
  for (const m of first.value) for (const id of [m.ta, m.tb]) degree.set(id, (degree.get(id) ?? 0) + 1);
  const busiest = [...new Map(first.value.filter((m) => m.seq_b != null && m.ra >= data.snapshots[0].ts)
    .map((m) => [m.tb, m])).values()].sort((a, b) => degree.get(b.tb) - degree.get(a.tb)).slice(0, 3);
  const busyHolds = busiest.map((m) => ({ trip: m.tb, ms: time(() => engine.hold(m.tb, m.seq_b, 60)).ms }));
  console.log(JSON.stringify({ currentForecastHold: current.ms, busyHolds }));
}
if (process.argv.includes('--profile')) {
  engine.apply(0);
  for (const [name, marker] of [['candidates', '// first timetable'], ['planned', '// every walking'],
    ['every-route', '// the second train'], ['journey', 'MATCH (s)-[:AT]'], ['next', null]]) {
    const query = marker ? `${original.slice(0, original.indexOf(marker))} RETURN count(*) AS n` : original;
    const result = time(() => q(db, query, { all: false }));
    console.log(JSON.stringify({ stage: name, cumulative: result.ms, rows: marker ? result.value[0].n : result.value.length }));
  }
}
db.free();
