// node test/priority.mjs: priority latency with the real WASM engine in a worker.
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { workerClient } from '../src/worker-client.js';

if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url));
  const [{ warning, snapshots }] = await once(worker, 'message');
  const sent = [];
  let started;
  const running = new Promise((resolve) => { started = resolve; });
  const port = { postMessage(request) {
    sent.push(request.type);
    worker.postMessage(request);
    if (request.type === 'forecast') started();
  } };
  worker.on('message', (data) => port.onmessage({ data }));
  const rpc = workerClient(port);
  const forecasts = Array.from({ length: snapshots - 1 }, (_, i) => rpc('forecast', i + 1, { background: true }));
  await running;
  const start = performance.now();
  const latency = async (type, payload) => {
    await rpc(type, payload);
    return +(performance.now() - start).toFixed(1);
  };
  const hold = latency('hold', warning), words = latency('words', 'elevator'), read = latency('read', 'MATCH (l:Line) RETURN count(l) AS n');
  console.log(JSON.stringify({ readerLatency: { hold: await hold, words: await words, read: await read },
    forecastsBeforeHold: sent.slice(0, sent.indexOf('hold')).length, queuedForecastsBypassed: forecasts.length - 1 }));
  await Promise.all(forecasts);
  await worker.terminate();
} else {
  const { default: init, RelateDb } = await import('@relate/relate-wasm');
  const { createEngine } = await import('../src/engine.js');
  const { loadQueries } = await import('./queries.mjs');
  const data = JSON.parse(readFileSync(new URL('../public/demo.json', import.meta.url)));
  await init({ module_or_path: readFileSync(new URL('../node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
  const engine = createEngine(new RelateDb(false, 'hybrid-search'), loadQueries());
  engine.build(data); engine.apply(0);
  const warning = engine.resolved().find((r) => r.seq_b != null && r.ra >= data.snapshots[0].ts && r.short_by > 0 && r.short_by < 55);
  parentPort.on('message', ({ id, type, payload }) => {
    try {
      const result = type === 'forecast' ? engine.forecast(payload) : type === 'hold'
        ? engine.hold(payload.tb, payload.seq_b, 60, 0) : type === 'words'
          ? engine.words(payload, data.snapshots[0].ts) : engine.read(payload);
      parentPort.postMessage({ id, ok: true, result });
    } catch (err) { parentPort.postMessage({ id, ok: false, error: err.message }); }
  });
  parentPort.postMessage({ warning, snapshots: data.snapshots.length });
}
