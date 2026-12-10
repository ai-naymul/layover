// Retrospective evaluation of the actual board query, independent of the frozen benchmark.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import init, { RelateDb } from '../web/node_modules/@relate/relate-wasm/relate.js';
import { createEngine, missedConnections, q } from '../web/src/engine.js';
import { loadQueries } from '../web/test/queries.mjs';
import { nextTwenty, closeCall } from '../web/src/presentation.js';
const root = new URL('../', import.meta.url);
const file = (p) => new URL(p, root);
export const pairKey = (r) => `${r.ta}|${r.tb}`;
export const horizon = (seconds) => seconds <= 180 ? '0 to 3' : seconds <= 600 ? '3 to 10' : '10 to 20';
export function counts(warnings, candidates, truth) {
  const status = (r) => truth.get(pairKey(r))?.outcome ?? 'unknown';
  const tp = warnings.filter((r) => status(r) === 'came true').length;
  const fp = warnings.filter((r) => status(r) === 'false alarm').length;
  const missed = candidates.filter((r) => status(r) === 'came true');
  const shown = new Set(warnings.map(pairKey));
  const found = missed.filter((r) => shown.has(pairKey(r))).length;
  return { warnings: warnings.length, tp, fp,
    disputed: warnings.filter((r) => status(r) === 'disputed').length,
    unknown: warnings.filter((r) => status(r) === 'unknown').length,
    precision: tp + fp ? tp / (tp + fp) : null,
    missed: missed.length, found, recall: missed.length ? found / missed.length : null };
}
export async function evaluate(data) {
  await init({ module_or_path: readFileSync(file('web/node_modules/@relate/relate-wasm/relate_bg.wasm')) });
  const Q = loadQueries(), db = new RelateDb(false, 'hybrid-search'), engine = createEngine(db, Q);
  const warnings = new Map(), candidates = new Map(), byHorizon = new Map();
  const universe = `MATCH (ta:Trip)-[p:PLANS]->(tb:Trip)
RETURN ta.id AS ta, tb.id AS tb, ta.line AS feeder, tb.line AS connect,
  p.a AS a, p.b AS b, p.sa AS sa, p.sd AS sd, p.walk AS walk`;
  try {
    engine.build(data);
    const planned = q(db, universe);
    console.error(`Built policy graph: ${planned.length} planned routes`);
    for (let i = 0; i < data.snapshots.length; i++) {
      engine.apply(i);
      const t = data.snapshots[i].ts;
      // Deduplicate across snapshots: one lifecycle, at the first displayed forecast.
      const shown = nextTwenty(missedConnections(engine.missed()), t).map((r) => ({ ...r, forecastAt: t }));
      const times = new Map(Object.entries(data.snapshots[i].live).flatMap(([id, evs]) => evs.map(([s, a, d]) => [`${id}|${s}`, { a, d }])));
      const candidateRoutes = nextTwenty(planned.map((p) => {
        const a = times.get(`${p.ta}|${p.a}`)?.a ?? p.sa;
        const d = times.get(`${p.tb}|${p.b}`)?.d;
        return { ...p, ra: a, rd: d ?? p.sd, predicted: d != null,
          short_by: a + p.walk - (d ?? p.sd), forecastAt: t };
      }), t);
      const eligible = missedConnections(candidateRoutes);
      console.error(`Snapshot ${i + 1}/${data.snapshots.length}: ${shown.length} warnings`);
      for (const r of shown) if (!warnings.has(pairKey(r))) warnings.set(pairKey(r), r);
      for (const r of eligible) if (!candidates.has(pairKey(r))) candidates.set(pairKey(r), r);
      // Each horizon is a separate opportunity analysis, deduplicated within that horizon.
      for (const h of ['0 to 3', '3 to 10', '10 to 20']) {
        if (!byHorizon.has(h)) byHorizon.set(h, [new Map(), new Map()]);
        for (const [rows, dest] of [[shown, byHorizon.get(h)[0]], [missedConnections(candidateRoutes.filter((r) => horizon(r.rd - t) === h)), byHorizon.get(h)[1]]]) {
          for (const r of rows) if (horizon(r.rd - t) === h && !dest.has(pairKey(r))) dest.set(pairKey(r), r);
        }
      }
    }
    const truth = new Map(), all = [...candidates.values(), ...warnings.values()];
    const pairs = [...new Map(all.map((r) => [pairKey(r), { ta: r.ta, tb: r.tb }])).values()];
    const batch = `UNWIND $pairs AS pair CALL { WITH pair
${Q.outcome.replace(/\$ta\b/g, 'pair.ta').replace(/\$tb\b/g, 'pair.tb')}
} RETURN pair.ta AS ta, pair.tb AS tb, outcome`;
    for (let i = 0; i < pairs.length; i += 250) for (const r of q(db, batch, { pairs: pairs.slice(i, i + 250) })) truth.set(pairKey(r), r);
    const W = [...warnings.values()], C = [...candidates.values()];
    const rail = (r) => [r.feeder, r.connect].some((l) => data.lines[l]?.mode === 'commuter_rail');
    const groups = [['All board warnings', () => true], ['Timetable fallback', (r) => !r.predicted],
      ['Commuter rail (either train)', rail], ['Close calls under 60 s', closeCall]];
    return groups.flatMap(([group, keep]) => [
      { group, horizon: 'Overall', ...counts(W.filter(keep), C.filter(keep), truth) },
      ...[...byHorizon].map(([h, [w, c]]) => ({ group, horizon: h, ...counts([...w.values()].filter(keep), [...c.values()].filter(keep), truth) })),
    ]);
  } finally { db.free(); }
}
export function report(data, results) {
  const fmt = (n) => n == null ? 'n/a' : n.toFixed(3);
  const clock = (s) => new Date(s * 1000).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', hour12: true });
  return `# The board's own rule (not pre-registered)

Generated by \`node eval/policy.mjs\` and \`make reproduce\`. Retrospective, not a new pre-registered result.

The pre-registered test scores all timetable-feasible train pairs with predictions for both trains, at their first candidate window 3 to 20 minutes ahead. This test runs the app's own \`missed.cypher\` with \`$all = false\` in real Relate WASM: PLANS, journey check, the 15-minute feeder limit, origin-only timetable fallback and connecting departures in the next 20 minutes. Each pair counts once overall, at its first displayed warning; later forecasts cannot add another warning lifecycle. The headline pre-registered result is unchanged.

Recorded Wednesday 9 December 2026, ${clock(data.snapshots[0].ts)} to ${clock(data.snapshots.at(-1).ts)} Boston time, ${data.snapshots.length} snapshots, every 10 minutes. Truth is \`outcome.cypher\`: observed times when both events on a route exist, otherwise final predictions; disputed and unknown are separate. Precision excludes disputed and unknown. Recall is warnings that came true divided by truly missed PLANS pairs whose connecting departure enters the next-20-minute window at any sampled snapshot. That denominator includes unpredicted trains and feeders over 15 minutes late, using timetable times where a forecast is absent, so display exclusions remain misses. It is limited to this exported timetable and the sampled window.

Each horizon is a separate opportunity analysis: a pair counts once within each horizon at its first warning or candidate opportunity there, so horizon rows do not sum to overall. Boundaries are (0, 3], (3, 10], (10, 20] minutes to connecting departure. Fallback means the connecting departure has no prediction. Commuter rail means either train. Close-call recall is conditional on candidate forecast shortfall or margin strictly under 60 s, using timetable substitutes when absent; it is not recall over all planned misses.

| Group | Horizon (min) | Warnings | Came true | False alarms | Disputed | Unknown | Precision | Truly missed planned | Found | Recall |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
${results.map((r) => `| ${r.group} | ${r.horizon} | ${r.warnings} | ${r.tp} | ${r.fp} | ${r.disputed} | ${r.unknown} | ${fmt(r.precision)} | ${r.missed} | ${r.found} | ${fmt(r.recall)} |`).join('\n')}

Reproduction needs no raw capture or embedding download. \`data/bench/board-weekday.payload.gz\` is a compressed derived export, not a table of answers. It was built with \`core/export_web.py --capture data/capture/weekday-2026-12-09 --at 1796822564 --duration 12000 --no-embeddings --out /tmp/layover-policy.json\`, then compressed by \`node eval/policy.mjs --pack /tmp/layover-policy.json\`. Alert vectors and map geometry are omitted from that evaluation-only payload. The untouched raw capture supplies the whole remaining day's truth evidence, including after the last evaluation snapshot. Ten-minute sampling can miss warnings between snapshots; these are connection counts, not passenger counts.
`;
}
async function main() {
  if (process.argv[2] === '--pack') {
    const d = JSON.parse(readFileSync(process.argv[3]));
    d.alerts = []; d.chips = [];
    for (const l of Object.values(d.lines)) delete l.paths;
    writeFileSync(file('data/bench/board-weekday.payload.gz'), gzipSync(JSON.stringify(d), { level: 9 }));
    return;
  }
  const data = JSON.parse(gunzipSync(readFileSync(file('data/bench/board-weekday.payload.gz'))));
  const result = await evaluate(data);
  writeFileSync(file('eval/POLICY.md'), report(data, result));
  console.log(report(data, result));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
