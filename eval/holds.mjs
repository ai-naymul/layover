// What the graph adds to a hold, and whether holds would have worked (not pre-registered). For every warning the
// board shows in the recorded demo hour, the connecting train is held 30 s, 1 min and 2 min at the transfer with the
// app's own Relate engine and Cypher; every planned connection to and from that train in the next hour is checked
// again. Then two frozen hold policies are backtested against the recorded times.
//   node eval/holds.mjs            writes eval/HOLDS.md from web/public/demo.json and web/src/calibration.js
import { readFileSync, writeFileSync } from 'node:fs';
import init, { RelateDb } from '../web/node_modules/@relate/relate-wasm/relate.js';
import { createEngine, q } from '../web/src/engine.js';
import { loadQueries } from '../web/test/queries.mjs';
import { nextTwenty } from '../web/src/presentation.js';
import { lineOf } from '../web/src/lines.js';
import { risk } from './calibrate.mjs';
import CALIBRATION from '../web/src/calibration.js';

const root = new URL('../', import.meta.url);
const file = (p) => new URL(p, root);
const LENGTHS = [30, 60, 120];
const RISK = 0.2;                                    // calibrated policy: at most 1 in 5 forecasts this far ahead erase the margin
const key = (r) => `${r.ta}|${r.tb}`;
const clock = (t) => new Date(t * 1000).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const mss = (s) => `${Math.floor(Math.abs(s) / 60)}:${String(Math.abs(s) % 60).padStart(2, '0')}`;
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
const name = (id) => lineOf(id).short;
const len = (s) => (s < 60 ? `${s} s` : `${s / 60} min`);

export async function holds(data) {
  await init({ module_or_path: readFileSync(file('web/node_modules/@relate/relate-wasm/relate_bg.wasm')) });
  const Q = loadQueries(), db = new RelateDb(false, 'hybrid-search'), engine = createEngine(db, Q);
  const rows = [];
  try {
    engine.build(data);
    for (let k = 0; k < data.snapshots.length; k++) {
      engine.apply(k);
      const t = data.snapshots[k].ts;
      const warnings = nextTwenty(engine.resolved(), t).filter((m) => m.seq_b != null);
      const groups = new Map();
      for (const m of warnings) {
        const g = `${m.tb}|${m.seq_b}`;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(m);
      }
      console.error(`forecast ${k + 1}/${data.snapshots.length} at ${clock(t)}: ${warnings.length} warnings, ${groups.size} connecting trains`);
      for (const ws of [...groups.values()].sort((a, b) => key(a[0]).localeCompare(key(b[0])))) {
        const m = ws[0];
        // A hold of h seconds moves the held train's departures by h, so it can only fix a warning whose best walking
        // route (any station) is at most h short before the hold. That bound comes from Relate's own feasibility query.
        const cohort = q(db, Q.hold_cohort, { held: m.tb, at: t });
        const before = new Map(q(db, Q.hold_feasibility, { pairs: cohort }).map((r) => [key(r), r.short_by]));
        const closest = Math.min(...ws.map((w) => before.get(key(w)) ?? w.short_by));
        const lengths = LENGTHS.filter((secs) => secs >= closest);
        if (!lengths.length) { rows.push({ k, t, held: m.tb, station: m.dest, warned: ws, outOfReach: true }); continue; }
        for (const secs of lengths) {
          const h = engine.hold(m.tb, m.seq_b, secs, k);
          const after = new Map(h.afterRows.map((r) => [key(r), r.short_by]));
          rows.push({ k, t, secs, held: m.tb, station: m.dest, connect: m.connect, connectTo: m.connect_to, sd: m.sd,
            warned: ws.map((w) => ({ ...w, margin: after.has(key(w)) ? -after.get(key(w)) : secs - w.short_by,
              feasible: after.has(key(w)) && after.get(key(w)) <= 0 })),
            saved: h.saved, broken: h.broken, cohort: h.cohort });
        }
      }
    }
  } finally { db.free(); }
  return rows;
}

// One decision per warned train pair: the first forecast at which the policy would hold, else an abstention.
export function backtest(rows, cal, calibrated) {
  const decided = new Map();
  for (const r of rows.filter((x) => !x.outOfReach).sort((a, b) => a.k - b.k || a.secs - b.secs)) {
    for (const w of r.warned) {
      if (decided.has(key(w)) || !w.feasible || r.broken.length) continue;
      if (calibrated && risk(cal, w.ra - r.t, w.margin) > RISK) continue;
      decided.set(key(w), { w, r });
    }
  }
  const out = { proposed: decided.size, rescued: 0, failed: 0, unnecessary: 0, unknown: 0, cases: [] };
  for (const { w, r } of decided.values()) {
    let verdict;
    if (w.outcome === 'false alarm') verdict = 'unnecessary';
    else if (w.outcome === 'came true' && w.final) verdict = -w.final.margin <= r.secs ? 'rescued' : 'failed';
    else verdict = 'unknown';
    out[verdict]++;
    out.cases.push({ w, r, verdict });
  }
  return out;
}

export function report(all, data, cal) {
  const lines = [];
  const outOfReach = all.filter((r) => r.outOfReach), rows = all.filter((r) => !r.outOfReach);
  const trains = new Set(rows.map((r) => `${r.k}|${r.held}|${r.station}`)).size;
  const helps = rows.filter((r) => r.warned.some((w) => w.feasible));
  const helpsButBreaks = helps.filter((r) => r.broken.length);
  const broken = helpsButBreaks.flatMap((r) => r.broken.map((b) => ({ ...b, holdAt: r.station })));
  lines.push('# Holds: what the graph adds, and whether they would have worked (not pre-registered)', '',
    `Generated by \`node eval/holds.mjs\` from \`web/public/demo.json\`, the app's recorded hour (${clock(data.snapshots[0].ts)} to ${clock(data.snapshots[data.snapshots.length - 1].ts)}`,
    `Boston time, Wednesday 9 December 2026, ${data.snapshots.length} forecasts), with the app's own Relate engine and Cypher (\`hold.cypher\`,`,
    '`hold_cohort.cypher`, `hold_feasibility.cypher`). For every warning the board shows in the next 20 minutes of each',
    'forecast, the connecting train is held 30 s, 1 min and 2 min at the transfer, and every planned connection to and from',
    'that train in the next hour is checked again, including feeders over 15 minutes late. A hold length is tested only if',
    "it could fix a warning: at least the warning's best-route shortfall before the hold, from Relate's feasibility query.",
    `${outOfReach.length} of ${outOfReach.length + trains} connecting trains were short by more than 2 minutes on every route for every warning.`,
    'These are connection-timing scenarios: only the held train\'s times change, and ridership is not in the data.', '',
    '## What the graph adds: the side effects a single-pair check cannot see', '',
    '| hold | holds tested | holds that fix a warning | of those, also break another connection | broken connections | at a later station on the held train\'s route |',
    '|---|---:|---:|---:|---:|---:|');
  for (const secs of [...LENGTHS, 'all']) {
    const rs = secs === 'all' ? rows : rows.filter((r) => r.secs === secs);
    const h = rs.filter((r) => r.warned.some((w) => w.feasible)), hb = h.filter((r) => r.broken.length);
    const b = hb.flatMap((r) => r.broken.map((x) => ({ ...x, holdAt: r.station })));
    lines.push(`| ${secs === 'all' ? 'all lengths' : len(secs)} | ${rs.length} | ${h.length} | ${hb.length} (${pct(hb.length, h.length)}) | ${b.length} | ${b.filter((x) => x.at !== x.holdAt).length} |`);
  }
  lines.push('', `Of ${helps.length} holds that make at least one warned connection feasible, **${helpsButBreaks.length} (${pct(helpsButBreaks.length, helps.length)})** also break another`,
    `modelled connection, and ${broken.filter((b) => b.at !== b.holdAt).length} of the ${broken.length} connections they break are at a later station on the held train's route.`, '');
  const seen = new Set();
  const examples = helpsButBreaks.filter((r) => r.broken.some((b) => b.at !== r.station))
    .sort((a, b) => (a.secs === 60 ? 0 : a.secs === 120 ? 1 : 2) - (b.secs === 60 ? 0 : b.secs === 120 ? 1 : 2) || a.t - b.t || a.held.localeCompare(b.held))
    .filter((r) => { const id = `${r.held}|${r.station}`; if (seen.has(id)) return false; seen.add(id); return true; }).slice(0, 3);
  lines.push('Three examples:', '');
  examples.forEach((r, i) => {
    const fixed = r.warned.filter((w) => w.feasible);
    lines.push(`${i + 1}. **${clock(r.t)} forecast: hold the ${name(r.connect)} train to ${r.connectTo} (timetable ${clock(r.sd)}) at ${r.station} for ${len(r.secs)}.**`,
      `   It makes ${fixed.map((w) => `${name(w.feeder)} to ${name(w.connect)} at ${w.dest} (was ${mss(w.short_by)} short; trains ${w.ta} to ${w.tb}; without a hold the next train is ${w.next ? `${Math.floor(w.next.dep / 60) - Math.floor(w.rd / 60)} minutes later` : 'not in the data'})`).join('; ')} feasible,`,
      `   but breaks ${r.broken.map((b) => `${name(b.feeder)} to ${name(b.connect)} at ${b.at} (now ${mss(b.short_by)} short; trains ${b.ta} to ${b.tb})`).join('; ')}.`,
      `   Held train ${r.held}; ${r.cohort} connections checked.`, '');
  });
  // ---- backtest
  const naive = backtest(all, cal, false), calib = backtest(all, cal, true);
  const b5 = (lead) => cal.buckets.find(({ lead_min: [lo] }) => lo === lead);
  lines.push('## Would the holds have worked? A backtest against the recorded times', '',
    'Forecasts are not truth. On the recorded weekday morning after the demo hour (`web/src/calibration.js`, from',
    '`node eval/calibrate.mjs`), arrivals came later than forecast by a median of',
    `${b5(0).later_by[9]} s when forecast under 5 minutes ahead, ${b5(5).later_by[9]} s at 5 to 10 minutes and ${b5(10).later_by[9]} s at 10 to 20 minutes (80th percentiles`,
    `${b5(0).later_by[15]} s, ${b5(5).later_by[15]} s and ${b5(10).later_by[15]} s). So a hold that works in a forecast can fail in reality.`, '',
    'Two frozen policies, one decision per warned train pair (the first forecast at which the policy would hold):',
    '- **naive:** the shortest hold (30 s, 1 min, 2 min) that makes the warned connection feasible in the forecast and breaks',
    '  no other modelled connection;',
    `- **calibrated:** the same, and the margin left must beat the forecast error at that distance: at most ${Math.round(RISK * 10)} in 10`,
    '  arrivals forecast that far ahead came later by more than the margin. Otherwise: re-check at the next forecast.', '',
    'Each proposed hold is then checked against the recorded times under the same timing assumption (the held train leaves',
    'that much later): **rescued** if the recorded shortfall is within the hold, **still missed** if not, **not needed** if the',
    'connection was made anyway (a false alarm). Without any hold, every connection that came true is missed.', '',
    '| policy | holds proposed | rescued | still missed | not needed | outcome unknown |', '|---|---:|---:|---:|---:|---:|');
  for (const [label, b] of [['naive', naive], ['calibrated', calib]]) {
    lines.push(`| ${label} | ${b.proposed} | ${b.rescued} (${pct(b.rescued, b.proposed)}) | ${b.failed} (${pct(b.failed, b.proposed)}) | ${b.unnecessary} | ${b.unknown} |`);
  }
  const declined = naive.cases.filter((c) => !calib.cases.some((d) => key(d.w) === key(c.w)));
  const tally = (cs) => ({ rescued: cs.filter((c) => c.verdict === 'rescued').length, failed: cs.filter((c) => c.verdict === 'failed').length, unnecessary: cs.filter((c) => c.verdict === 'unnecessary').length });
  const d = tally(declined);
  lines.push('', `Of the ${declined.length} holds the naive policy proposes and the calibrated one declines, ${d.failed} would have been still missed, ${d.unnecessary} not needed`,
    `and ${d.rescued} rescued. Holds proposed by the calibrated policy:`, '');
  for (const c of calib.cases.sort((a, b) => a.r.t - b.r.t || key(a.w).localeCompare(key(b.w)))) {
    lines.push(`- ${clock(c.r.t)} forecast: hold the ${name(c.w.connect)} train to ${c.w.connect_to} at ${c.w.dest} ${len(c.r.secs)} for the ${name(c.w.feeder)} train (forecast ${mss(c.w.short_by)} short, margin ${mss(c.w.margin)}): **${c.verdict === 'failed' ? 'still missed' : c.verdict === 'unnecessary' ? 'not needed' : c.verdict}**${c.w.final ? ` (recorded ${c.w.final.margin >= 0 ? `${mss(c.w.final.margin)} spare` : `${mss(-c.w.final.margin)} short`})` : ''}.`);
  }
  const gb = naive.cases.find((c) => c.w.connect === 'CR-Greenbush');
  if (gb) lines.push('', `The demo's Greenbush warning: at ${clock(gb.r.t)} the naive policy holds the Greenbush train ${len(gb.r.secs)} (forecast ${mss(gb.w.short_by)} short, margin ${mss(gb.w.margin)});`,
    `in the recording the connection was ${gb.w.final ? `${mss(-gb.w.final.margin)} short` : 'missed'}, so the hold would not have saved it. The calibrated policy ${calib.cases.some((c) => key(c.w) === key(gb.w)) ? 'also holds' : 'declines: forecasts that far ahead too often run later than the margin'}.`);
  lines.push('', '## What this does and does not show', '',
    '- The graph does not make predictions more accurate: a single walking time for every transfer scores almost the same',
    '  in the pre-registered test (eval/WEEKDAY.md). Its value is following the connections: the walk between platforms, the',
    '  next train that reaches the same place, and the other connections a hold changes further along a train\'s route.',
    '- The backtest is a counterfactual timing check on one recorded hour, not evidence from real interventions: a real hold',
    '  could change other trains, and counts are train-to-train connections, not passengers.', '');
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const data = JSON.parse(readFileSync(file('web/public/demo.json'), 'utf8'));
  const cal = CALIBRATION;
  const rows = await holds(data);
  writeFileSync(file('eval/HOLDS.md'), report(rows, data, cal));
  console.error('wrote eval/HOLDS.md');
}
