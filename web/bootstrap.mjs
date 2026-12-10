// Generated from the committed payload and the app's real Relate queries at build time.
// No forecasts or graph facts are maintained by hand.
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import init, { RelateDb } from '@relate/relate-wasm';
import { createEngine, q } from './src/engine.js';

export async function bootstrapInputs() {
  const payload = await readFile(new URL('./public/demo.json', import.meta.url), 'utf8');
  const dir = new URL('./src/cypher/', import.meta.url);
  const Q = {};
  async function walk(at, prefix = '') {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const url = new URL(entry.name, at);
      if (entry.isDirectory()) await walk(new URL(entry.name + '/', at), prefix + entry.name + '/');
      else if (entry.name.endsWith('.cypher')) Q[prefix + entry.name.slice(0, -7)] = await readFile(url, 'utf8');
    }
  }
  await walk(dir);
  const stamp = createHash('sha256').update(payload).update(JSON.stringify(Object.entries(Q).sort())).update(await readFile(new URL('./src/engine.js', import.meta.url))).digest('hex');
  return { data: JSON.parse(payload), Q, stamp };
}

export function captureBootstrap(engine, db) {
  const plans = q(db, `MATCH (ta:Trip)-[p:PLANS]->(tb:Trip)
    RETURN ta.id AS ta, tb.id AS tb, p.a AS a, p.b AS b, p.walk AS walk,
      p.seq_a AS seq_a, p.seq_b AS seq_b, p.sa AS sa, p.sd AS sd
    ORDER BY id(p)`);
  engine.apply(0);
  const raw = engine.missed();
  return { plans, raw, result: engine.resolved(), omitted: engine.omitted() };
}

export async function generateBootstrap(inputs) {
  const { data, Q, stamp } = inputs ?? await bootstrapInputs();
  await init({ module_or_path: await readFile(new URL('./node_modules/@relate/relate-wasm/relate_bg.wasm', import.meta.url)) });
  const db = new RelateDb(false, 'hybrid-search');
  try {
    const engine = createEngine(db, Q);
    engine.build(data);
    return { stamp, ...captureBootstrap(engine, db) };
  } finally { db.free(); }
}

export function bootstrapPlugin() {
  let cached;
  const get = () => cached ??= generateBootstrap();
  return {
    name: 'layover-bootstrap',
    buildStart() { cached = null; this.addWatchFile(new URL('./src/engine.js', import.meta.url).pathname); },
    resolveId(id) { if (id === 'virtual:layover-bootstrap') return '\0layover-bootstrap'; },
    async load(id) {
      if (id !== '\0layover-bootstrap') return;
      this.addWatchFile(new URL('./public/demo.json', import.meta.url).pathname);
      if (this.meta.watchMode) return `export default {first: '/__layover_bootstrap.json', plans: '/__layover_plans.json', payload: '/demo.json'};`;
      const { plans, ...first } = await get();
      const ref = this.emitFile({ type: 'asset', name: 'bootstrap.json', source: JSON.stringify(first) });
      const payloadRef = this.emitFile({ type: 'asset', name: 'demo.json', source: await readFile(new URL('./public/demo.json', import.meta.url)) });
      const planRef = this.emitFile({ type: 'asset', name: 'plans.json', source: JSON.stringify(plans) });
      return `export default {first: import.meta.ROLLUP_FILE_URL_${ref}, plans: import.meta.ROLLUP_FILE_URL_${planRef}, payload: import.meta.ROLLUP_FILE_URL_${payloadRef}};`;
    },
    configureServer(server) {
      server.watcher.on('change', (file) => {
        if (file.endsWith('/demo.json') || file.endsWith('.cypher') || file.endsWith('/src/engine.js')) {
          cached = null; server.ws.send({ type: 'full-reload' });
        }
      });
      server.middlewares.use('/__layover_plans.json', async (_req, res, next) => {
        try { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify((await get()).plans)); }
        catch (error) { next(error); }
      });
      server.middlewares.use('/__layover_bootstrap.json', async (_req, res, next) => {
        try { res.setHeader('Content-Type', 'application/json'); const { plans, ...first } = await get(); res.end(JSON.stringify(first)); }
        catch (error) { next(error); }
      });
    },
  };
}
