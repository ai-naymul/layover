import { assertReadOnly, assertReadPlan } from './read-only.js';
// Layover's Relate engine: build the graph from the payload and run the queries.
// The Cypher lives in web/src/cypher/*.cypher and is read, unchanged, by the browser worker, the Node tests
// (web/test), the Python store builder (core/store.py) and the benchmark cross-check (eval/crosscheck.py), so the
// query shown on screen is the query that runs everywhere.

export function q(db, cypher, params) {
  const out = JSON.parse(db.execute(cypher, JSON.stringify(params ?? {})));
  if (out.error) throw new Error(`${out.error.message || JSON.stringify(out.error)}\n${cypher}`);
  return out.rows ?? [];
}

// a .cypher file may hold several statements separated by ';' at the end of a line
export const statements = (text) => text.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);

const stations = new WeakMap();
const stationOf = (d) => { if (!stations.has(d)) stations.set(d, new Map(d.stops.map((x) => [x.id, x.station]))); return stations.get(d); };

// the parameter rows for each build file; core/store.py builds the same rows from the same payload
export function rowsFor(d) {
  return {
    '1_lines': Object.entries(d.lines).map(([id, l]) => ({ id, name: l.name, color: l.color, mode: l.mode })),
    '2_stations': d.stations,
    '3_stops': d.stops,
    '4_transfers': d.transfers,
    '5_trips': d.trips.map((t) => ({ id: t.id, line: t.line, direction: t.direction, headsign: t.headsign, added: t.added, mid: t.mid,
      first_seq: t.events.map((e) => e[1]).filter((seq) => seq != null).sort((a, b) => a - b)[0] ?? null })),
    // rest: the stations this train still calls at after this stop, in order (for the next-chance search)
    '6_stop_events': d.trips.flatMap((t) => {
      const order = t.events.filter((e) => e[1] != null).sort((a, b) => a[1] - b[1]);
      return t.events.map(([s, seq, sa, sd]) => {
        const times = d.truth?.[`${t.id}|${s}`];
        const [fa = null, fd = null, oa = null, od = null] = times ?? [];
        const rest = seq == null ? [] : order.filter((e) => e[1] > seq).map((e) => stationOf(d).get(e[0])).filter(Boolean);
        return { t: t.id, s, seq, sa, sd, fa, fd, oa, od, truth: !!times, rest };
      });
    }),
    // Recorded tracks can differ from the timetable's tracks. Keep every truth fact.
    '6_truth': Object.entries(d.truth ?? {}).map(([key, [fa, fd, oa, od]]) => {
      const [t, s] = key.split('|');
      return { t, s, fa, fd, oa, od };
    }),
    '7_alerts': d.alerts.map((a) => ({ id: a.id, header: a.header, effect: a.effect, cause: a.cause, active_from: a.active_from, active_to: a.active_to, emb: a.emb })),
    '9_alert_links': d.alerts.map((a) => ({ id: a.id, stops: a.stops, lines: a.lines })),
  };
}

export const snapshotRows = (snap) =>
  Object.entries(snap.live).flatMap(([t, evs]) => evs.map(([s, ra, rd]) => ({ t, s, ra, rd })));

// typed text goes to a Lucene-style full-text index: keep letters, digits and spaces, so nothing typed is query syntax
const words = (text) => String(text ?? '').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/(^|\s)[-']+|[-']+(?=\s|$)/g, ' ')
  .replace(/\b(AND|OR|NOT|TO)\b/g, (w) => w.toLowerCase()).replace(/\s+/g, ' ').trim().slice(0, 200);
export const stationText = (text) => String(text).toLowerCase().replace(/[.']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const tidy = (rows) => rows.map((r) => ({ ...r, links: (r.links || []).filter((l) => l && l[0] && l[1]) }));


export function createEngine(db, Q) {
  const compiled = new Map();
  const run = (text, params) => {
    if (!compiled.has(text)) compiled.set(text, statements(text));
    let last = [];
    for (const st of compiled.get(text)) last = q(db, st, params);
    return last;
  };
  const heldMissed = Q.missed.replace('WHERE NOT $all',
    'WHERE NOT $all\n    AND (ta.id = $affected OR\n      tb.id = $affected)');
  const builds = Object.keys(Q).filter((k) => k.startsWith('build/')).sort();
  let data = null, current = -1, missedCache = null, snapshots = [];
  const forecasts = new Map(), outcomes = new Map(), exclusions = new Map();
  const outcomeBatch = `UNWIND $pairs AS pair
CALL { WITH pair
${Q.outcome.replace(/\$ta\b/g, 'pair.ta').replace(/\$tb\b/g, 'pair.tb')}
}
RETURN pair.ta AS ta, pair.tb AS tb,
  outcome, final, resolveAt, observed, dispute`;
  const truth = ({ observed, ...result }) => ({ ...result,
    truthSource: observed && data.meta?.observed_truth
      ? 'observed from vehicle positions' : "the feed's final prediction for both trains" });
  const attachData = (d) => { data = d; snapshots = d.snapshots.map(snapshotRows); forecasts.clear(); outcomes.clear(); exclusions.clear(); missedCache = null; };
  const engine = {
    build(d, { live = false, plans = null } = {}) {
      attachData(d);
      const rows = rowsFor(d);
      // Live predictions start wherever the API's window starts, not at the train's true origin, so live mode never
      // substitutes a timetable departure at a 'first stop': both trains need real predictions.
      if (live) for (const t of rows['5_trips']) t.first_seq = null;
      for (const name of builds) {
        if (!live && plans && name === 'build/6_stop_plans') {
          for (let i = 0; i < plans.length; i += 2000) run(Q.cached_plans, { rows: plans.slice(i, i + 2000) });
          continue;
        }
        const query = live ? Q[name.replace('build/', 'live/')] ?? Q[name] : Q[name];
        const r = rows[name.slice('build/'.length)];
        if (r === undefined) { run(query); continue; }
        for (let i = 0; i < r.length; i += 2000) run(query, { rows: r.slice(i, i + 2000) });
      }
      return engine.stats();
    },
    prime(i, raw, resolved, omitted) {
      forecasts.set(i, raw);
      for (const { ta, tb, outcome, final, resolveAt, dispute, truthSource } of resolved) {
        outcomes.set(`${ta}|${tb}`, { outcome, final, resolveAt, dispute, truthSource });
      }
      exclusions.set(i, omitted);
    },
    // reuse a store that was built before (reopened from the browser's file system)
    attach(d) { attachData(d); return engine; },
    stats() {
      const n = (label) => q(db, `MATCH (n:${label}) RETURN count(n) AS n`)[0].n;
      const v = q(db, 'CALL dbms.components()').find((c) => c.name === 'Relate');
      return { version: v?.versions?.[0], lines: n('Line'), stations: n('Station'), stops: n('Stop'), trips: n('Trip'), alerts: n('Alert'),
        transfers: q(db, 'MATCH ()-[x:TRANSFER]->() RETURN count(x) AS n')[0].n };
    },
    // apply the feed's predictions as they were at snapshot i
    apply(i) {
      missedCache = forecasts.get(i) ?? null;
      run(Q.snapshot_clear);
      const rows = snapshots[i];
      for (let k = 0; k < rows.length; k += 2000) run(Q.snapshot_set, { rows: rows.slice(k, k + 2000) });
      current = i;
      return current;
    },
    get snapshot() { return current; },
    // run forecast k again from scratch (the opening one is painted from the build) and keep the fresh result
    verify(k) {
      const back = current;
      try {
        engine.apply(k);
        forecasts.delete(k); missedCache = null;
        return engine.resolved();
      } finally { engine.apply(back); }
    },
    // the missed connections as forecast k predicted them, leaving the current forecast in place
    forecast(k) {
      const back = current;
      try {
        engine.apply(k);
        return engine.resolved();
      } finally { engine.apply(back); }
    },
    outcome(ta, tb) { return truth(run(Q.outcome, { ta, tb })[0]); },
    // Read the actual matched entities in the warning's forecast, then restore the clock.
    path(warning, snap = current) {
      const back = current;
      try {
        if (snap !== current) engine.apply(snap);
        return run(Q.path, warning)[0] ?? null;
      } finally {
        if (back !== current) engine.apply(back);
      }
    },
    resolved() {
      const rows = missedConnections(engine.missed());
      const pairs = rows.filter((m) => !outcomes.has(`${m.ta}|${m.tb}`)).map(({ ta, tb }) => ({ ta, tb }));
      if (pairs.length) for (const { ta, tb, ...result } of run(outcomeBatch, { pairs })) {
        outcomes.set(`${ta}|${tb}`, truth(result));
      }
      return rows.map((m) => ({ ...m, ...outcomes.get(`${m.ta}|${m.tb}`) }));
    },
    // all=true keeps every pair, as the benchmark scores them; the app shows journeys only
    missed: (all = false, affected = null) => {
      if (affected !== null) return run(heldMissed, { all, affected });
      if (all) return run(Q.missed, { all });
      if (!missedCache) {
        missedCache = run(Q.missed, { all });
        forecasts.set(current, missedCache);
      }
      return missedCache;
    },
    omitted() {
      if (!exclusions.has(current)) {
        const visible = new Set(missedConnections(engine.missed()).map((m) => `${m.ta}|${m.tb}`));
        const late = missedConnections(run(Q.missed.replace('AND eA.ra <= eA.sa + 900',
          'AND eA.ra > eA.sa + 900'), { all: false }));
        exclusions.set(current, late.filter((m) => !visible.has(`${m.ta}|${m.tb}`)));
      }
      return exclusions.get(current);
    },
    // an example question: its vector (worked out in advance) and its words, fused in one SEARCH
    hybrid: (qvec, text, t) => tidy(run(Q.hybrid, { q: qvec, text: words(text) || 'alert', transfer: /transfer/i.test(text), t })),
    // a question typed in the page: there is no model here to embed it, so it runs on the full-text index alone
    stations: (text) => run(Q.station_words, { stationText: stationText(text) }),
    words: (text, t) => {
      if (!words(text)) return [];
      const stations = engine.stations(text);
      let remaining = stationText(text);
      for (const station of stations) remaining = remaining.replace(stationText(station.name), ' ');
      if (stations.length) remaining = remaining.replace(/\b(at|in|on|the|station)\b/g, ' ').trim();
      return tidy(run(Q.words, { text: words(stations.length ? remaining : text) || 'alert',
        stations: stations.map((s) => s.id), stationOnly: stations.length > 0 && !remaining.trim(),
        transfer: /transfer/i.test(text), t }));
    },
    // a dispatcher's what-if: the connecting train waits `secs` at the transfer; which connections does that
    // save, and which does it break further along that train's route? The snapshot is restored afterwards.
    // `snap` is the forecast the warning came from: a hold is judged against what that feed predicted.
    hold(tb, seq, secs, snap = current) {
      const back = current, backCache = missedCache;
      let before, after, heldTimes;
      try {
        if (snap !== current) engine.apply(snap);
        const at = data.snapshots[snap].ts;
        const pairs = run(Q.hold_cohort, { held: tb, at });
        before = run(Q.hold_feasibility, { pairs });
        heldTimes = run(Q.hold_before, { tb });
        run(Q.hold, { tb, seq, hold: secs });
        after = run(Q.hold_feasibility, { pairs });
      } finally {
        if (back !== snap) engine.apply(back);
        else if (heldTimes) run(Q.hold_restore, { tb, rows: heldTimes });
        missedCache = backCache ?? forecasts.get(back) ?? null;
      }
      const key = (m) => `${m.ta}|${m.tb}`;
      const was = new Map(before.map((m) => [key(m), m]));
      const saved = after.filter((m) => was.get(key(m)).short_by > 0 && m.short_by <= 0);
      const broken = after.filter((m) => was.get(key(m)).short_by <= 0 && m.short_by > 0);
      return { saved, broken, cohort: before.length, afterRows: after,
        before: before.filter((m) => m.short_by > 0).length,
        after: after.filter((m) => m.short_by > 0).length,
        at: data.snapshots[snap].ts };
    },
    // alerts in force at either end of a warned transfer that affect the walk (elevators, closures)
    transferAlerts: (m, t) => run(Q.transfer_alerts, { stop_a: m.stop_a, stop_b: m.stop_b, t }),
    // read-only Cypher for the query drawer
    read(cypher) {
      assertReadOnly(cypher);
      const params = { all: false };
      const explained = JSON.parse(db.execute(`EXPLAIN ${cypher}`, JSON.stringify(params)));
      if (explained.error) throw new Error(explained.error.message ?? explained.error);
      assertReadPlan(explained.plan);
      return q(db, cypher, params);
    },
  };
  return engine;
}

// Several transfer routes can join the same two trains (platform to platform at Downtown Crossing, or the walk to
// Park Street). Count each trip pair once and keep its closest call.
export function missedConnections(rows) {
  const best = new Map();
  for (const r of rows) {
    const k = `${r.ta}|${r.tb}`;
    if (!best.has(k) || r.short_by < best.get(k).short_by) best.set(k, r);
  }
  return [...best.values()].sort((a, b) => a.ra - b.ra || a.short_by - b.short_by);
}
