// Layover's Relate engine: build the graph from the payload and run the queries.
// The Cypher lives in web/src/cypher/*.cypher and is read, unchanged, by the browser worker, the Node tests
// (web/test), the Python store builder (core/store.py) and the benchmark cross-check (eval/crosscheck.py), so the
// query shown on screen is the query that runs everywhere.

export function q(db, cypher, params) {
  const out = JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : undefined));
  if (out.error) throw new Error(`${out.error.message || JSON.stringify(out.error)}\n${cypher}`);
  return out.rows ?? [];
}

// a .cypher file may hold several statements separated by ';' at the end of a line
export const statements = (text) => text.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean);

// the parameter rows for each build file; core/store.py builds the same rows from the same payload
export function rowsFor(d) {
  return {
    '1_lines': Object.entries(d.lines).map(([id, l]) => ({ id, name: l.name, color: l.color, mode: l.mode })),
    '2_stations': d.stations,
    '3_stops': d.stops,
    '4_transfers': d.transfers,
    '5_trips': d.trips.map((t) => ({ id: t.id, line: t.line, direction: t.direction, headsign: t.headsign, added: t.added, mid: t.mid })),
    '6_stop_events': d.trips.flatMap((t) => t.events.map(([s, seq, sa, sd]) => ({ t: t.id, s, seq, sa, sd }))),
    '7_alerts': d.alerts.map((a) => ({ id: a.id, header: a.header, effect: a.effect, cause: a.cause, active_from: a.active_from, active_to: a.active_to, emb: a.emb })),
    '9_alert_links': d.alerts.map((a) => ({ id: a.id, stops: a.stops, lines: a.lines })),
  };
}

export const snapshotRows = (snap) =>
  Object.entries(snap.live).flatMap(([t, evs]) => evs.map(([s, ra, rd]) => ({ t, s, ra, rd })));

// typed text goes to a Lucene-style full-text index: keep letters, digits and spaces, so nothing typed is query syntax
const words = (text) => String(text ?? '').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/(^|\s)[-']+|[-']+(?=\s|$)/g, ' ')
  .replace(/\b(AND|OR|NOT|TO)\b/g, (w) => w.toLowerCase()).replace(/\s+/g, ' ').trim().slice(0, 200);
const tidy = (rows) => rows.map((r) => ({ ...r, links: (r.links || []).filter((l) => l && l[0] && l[1]) }));

const WRITES = /\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|LOAD|FOREACH|INSERT)\b/i;

export function createEngine(db, Q) {
  const run = (text, params) => {
    let last = [];
    for (const st of statements(text)) last = q(db, st, params);
    return last;
  };
  const builds = Object.keys(Q).filter((k) => k.startsWith('build/')).sort();
  let data = null, current = -1;
  const engine = {
    build(d, { live = false } = {}) {
      data = d;
      const rows = rowsFor(d);
      for (const name of builds) {
        const query = live ? Q[name.replace('build/', 'live/')] ?? Q[name] : Q[name];
        const r = rows[name.slice('build/'.length)];
        if (r === undefined) { run(query); continue; }
        for (let i = 0; i < r.length; i += 2000) run(query, { rows: r.slice(i, i + 2000) });
      }
      return engine.stats();
    },
    // reuse a store that was built before (reopened from the browser's file system)
    attach(d) { data = d; return engine; },
    stats() {
      const n = (label) => q(db, `MATCH (n:${label}) RETURN count(n) AS n`)[0].n;
      const v = q(db, 'CALL dbms.components()').find((c) => c.name === 'Relate');
      return { version: v?.versions?.[0], lines: n('Line'), stations: n('Station'), stops: n('Stop'), trips: n('Trip'), alerts: n('Alert'),
        transfers: q(db, 'MATCH ()-[x:TRANSFER]->() RETURN count(x) AS n')[0].n };
    },
    // apply the feed's predictions as they were at snapshot i
    apply(i) {
      run(Q.snapshot_clear);
      const rows = snapshotRows(data.snapshots[i]);
      for (let k = 0; k < rows.length; k += 2000) run(Q.snapshot_set, { rows: rows.slice(k, k + 2000) });
      current = i;
      return current;
    },
    get snapshot() { return current; },
    // the missed connections as forecast k predicted them, leaving the current forecast in place
    forecast(k) {
      const back = current;
      engine.apply(k);
      const rows = missedConnections(engine.missed());
      engine.apply(back);
      return rows;
    },
    // all=true keeps every pair, as the benchmark scores them; the app shows journeys only
    missed: (all = false) => run(Q.missed, { all }),
    // an example question: its vector (worked out in advance) and its words, fused in one SEARCH
    hybrid: (qvec, text, t) => tidy(run(Q.hybrid, { q: qvec, text: words(text) || 'alert', t })),
    // a question typed in the page: there is no model here to embed it, so it runs on the full-text index alone
    words: (text, t) => (words(text) ? tidy(run(Q.words, { text: words(text), t })) : []),
    // a dispatcher's what-if: the connecting train waits `secs` at the transfer; which connections does that
    // save, and which does it break further along that train's route? The snapshot is restored afterwards.
    // `snap` is the forecast the warning came from: a hold is judged against what that feed predicted.
    hold(tb, seq, secs, snap = current) {
      const back = current;
      engine.apply(snap);
      const before = missedConnections(engine.missed());
      run(Q.hold, { tb, seq, hold: secs });
      const after = missedConnections(engine.missed());
      engine.apply(back);
      const key = (m) => `${m.ta}|${m.tb}`;
      const was = new Set(before.map(key)), now = new Set(after.map(key));
      return { saved: before.filter((m) => !now.has(key(m))), broken: after.filter((m) => !was.has(key(m))), before: before.length, after: after.length, at: data.snapshots[snap].ts };
    },
    // read-only Cypher for the query drawer
    read(cypher) {
      if (WRITES.test(cypher.replace(/\/\/.*$/gm, ''))) throw new Error('This drawer is read-only: CREATE, MERGE, SET and DELETE are not allowed.');
      return q(db, cypher);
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
