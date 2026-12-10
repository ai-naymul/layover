// Real-WASM timings, separate from concurrent correctness tests.
// Run from web/: node test/graph-timings.mjs
import { readFileSync } from 'node:fs';
import init, { RelateDb } from '@relate/relate-wasm';
import { createEngine, missedConnections, statements, q } from '../src/engine.js';
import { loadQueries } from './queries.mjs';

const start = performance.now();
await init({ module_or_path: readFileSync(new URL('../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
const data = JSON.parse(readFileSync(new URL('../public/demo.json', import.meta.url), 'utf8'));
const Q = loadQueries();
const db = new RelateDb(false, 'hybrid-search');
const planStatements = new Set(statements(Q['build/6_stop_plans']));
const execute = db.execute.bind(db);
let planMs = 0;
db.execute = (query, params) => {
  const at = performance.now();
  const result = execute(query, params);
  if (planStatements.has(query)) planMs += performance.now() - at;
  return result;
};
const seconds = (ms) => +(ms / 1000).toFixed(3);
try {
  const engine = createEngine(db, Q);
  engine.build(data); engine.apply(0);
  console.log('Cold opening (WASM init, payload, build, initial snapshot):', seconds(performance.now() - start), 's');
  console.log('PLANS build:', seconds(planMs), 's;', q(db, 'MATCH ()-[p:PLANS]->() RETURN count(p) AS n')[0].n, 'relationships');
  const times = [], counts = [];
  for (let i = 0; i < data.snapshots.length; i++) {
    engine.apply(i);
    const at = performance.now();
    const rows = engine.missed();
    times.push(seconds(performance.now() - at)); counts.push(rows.length);
  }
  console.log('missed() per forecast (s):', times, '; route counts:', counts);
  engine.apply(0);
  const m = missedConnections(engine.missed()).find((r) => r.seq_b != null && r.ra >= data.snapshots[0].ts);
  let at = performance.now();
  const hold = engine.hold(m.tb, m.seq_b, m.short_by + 30);
  console.log('Targeted hold:', seconds(performance.now() - at), 's;', hold.saved.length, 'saved,', hold.broken.length, 'broken');
  const fresh = createEngine(db, Q);
  fresh.attach(data); fresh.apply(0);
  at = performance.now();
  for (let i = 0; i < data.snapshots.length; i++) fresh.forecast(i);
  console.log('Seven uncached forecasts (snapshot writes, missed, batched outcomes, restoration):', seconds(performance.now() - at), 's');
} finally { db.free(); }
