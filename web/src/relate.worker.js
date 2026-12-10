// Relate runs here, in a dedicated worker, so the map never stutters while the graph works.
// The graph is saved in the browser's private file system (OPFS) when it can be, so a reload reopens it from disk
// instead of rebuilding it. The Cypher comes from ./cypher/*.cypher, the same files the tests and Python use.
import init, { RelateDb } from '@relate/relate-wasm';
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';
import { createEngine, missedConnections, q } from './engine.js';

const files = import.meta.glob('./cypher/**/*.cypher', { query: '?raw', import: 'default', eager: true });
const Q = Object.fromEntries(Object.entries(files).map(([k, v]) => [k.replace('./cypher/', '').replace('.cypher', ''), v]));

// COMBINE (vector + full-text in one SEARCH) is a Relate 1.5 preview feature; this opts in for this store only
const PREVIEW = 'hybrid-search';
let engine;
let liveDb, liveEngine, liveAt;

function rebuildLive(data) {
  const t0 = performance.now();
  liveEngine = null;
  liveDb?.free();
  liveDb = new RelateDb(false, PREVIEW);
  liveEngine = createEngine(liveDb, Q);
  const stats = liveEngine.build(data, { live: true });
  liveEngine.apply(0);
  liveAt = data.snapshots[0].ts;
  // Keep the query result with live warnings so passed rows can still show their original forecast.
  const result = missedConnections(liveEngine.missed()).map((m) => ({ ...m, matchedPath: liveEngine.path(m, 0) }));
  return { stats, result, omitted: liveEngine.omitted(), ms: Math.round(performance.now() - t0) };
}

async function open({ data, bootstrap, plansURL }) {
  await init({ module_or_path: wasmUrl });
  const stamp = `${bootstrap.stamp}|${PREVIEW}`;
  let db, storage = 'memory';
  try {
    db = await RelateDb.open('opfs://layover', false, PREVIEW);
    storage = 'opfs';
  } catch {
    db = new RelateDb(false, PREVIEW);                    // no OPFS (older browser, private mode): keep it in memory
  }
  const t0 = performance.now();
  let reopened = false;
  if (storage === 'opfs') {
    const meta = q(db, 'MATCH (m:Meta) RETURN m.stamp AS stamp');
    if (meta[0]?.stamp === stamp) reopened = true;
    else q(db, 'MATCH (n) DETACH DELETE n');             // a different recording: start fresh
  }
  engine = createEngine(db, Q);
  if (!reopened) {
    const plans = await fetch(plansURL).then((r) => r.ok ? r.json() : null).catch(() => null);
    engine.build(data, { plans });
    q(db, 'CREATE (:Meta {stamp: $stamp})', { stamp });
  } else {
    engine.attach(data);
  }
  engine.prime(0, bootstrap.raw, bootstrap.result, bootstrap.omitted);
  return { ...engine.stats(), storage, reopened, ms: Math.round(performance.now() - t0) };
}

const timed = (fn) => { const t0 = performance.now(); const result = fn(); return { result, ms: Math.round(performance.now() - t0) }; };

self.onmessage = async (e) => {
  const { id, type, payload } = e.data;
  try {
    let result;
    if (type === 'open') result = await open(payload);
    else if (type === 'live') result = rebuildLive(payload);
    else if (type === 'live-hold') {
      if (payload.liveAt !== liveAt) throw new Error('This forecast has been replaced. Open a current row and try again.');
      result = timed(() => liveEngine.hold(payload.tb, payload.seq, payload.secs, 0));
    }
    else if (type === 'live-path') {
      if (payload.liveAt !== liveAt) throw new Error('This forecast has been replaced. Open a current row and try again.');
      result = timed(() => liveEngine.path(payload, 0));
    }
    else if (type === 'path') result = timed(() => engine.path(payload, payload.snap));
    else if (type === 'transfer-alerts') result = engine.transferAlerts(payload.m, payload.t);
    else if (type === 'live-transfer-alerts') result = liveEngine.transferAlerts(payload.m, payload.t);
    else if (type === 'live-words') { result = timed(() => liveEngine.words(payload.text, payload.t)); result.stations = liveEngine.stations(payload.text); }
    else if (type === 'apply') {
      result = timed(() => { engine.apply(payload); return engine.resolved(); });
      result.omitted = engine.omitted();
    }
    else if (type === 'hybrid') result = timed(() => engine.hybrid(payload.qvec, payload.text, payload.t));
    else if (type === 'words') { result = timed(() => engine.words(payload.text, payload.t)); result.stations = engine.stations(payload.text); }
    else if (type === 'forecast') result = timed(() => engine.forecast(payload));
    else if (type === 'verify') result = timed(() => engine.verify(payload));
    else if (type === 'hold') result = timed(() => engine.hold(payload.tb, payload.seq, payload.secs, payload.snap));
    else if (type === 'read') result = timed(() => engine.read(payload));
    else if (type === 'queries') result = { missed: Q.missed, hybrid: Q.hybrid, words: Q.words, hold: Q.hold, path: Q.path };
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message ?? err) });
  }
};
