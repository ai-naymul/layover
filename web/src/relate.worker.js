// Relate WASM runs here, off the main thread, so the map never stutters while the graph works.
// The queries themselves live in engine.js (shared with the Node test).
import init, { RelateDb } from '@relate/relate-wasm';
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';
import { buildStore, cascade, hybrid } from './engine.js';

let db;

self.onmessage = async (e) => {
  const { id, type, payload } = e.data;
  try {
    let result;
    if (type === 'build') {
      await init({ module_or_path: wasmUrl });
      db = new RelateDb();
      const t0 = performance.now();
      result = { ...buildStore(db, payload), ms: Math.round(performance.now() - t0) };
    } else if (type === 'cascade') {
      const t0 = performance.now();
      result = { rows: cascade(db), ms: Math.round(performance.now() - t0) };
    } else if (type === 'hybrid') {
      result = hybrid(db, payload.qvec);
    }
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message ?? err) });
  }
};
