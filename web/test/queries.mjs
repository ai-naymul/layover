// Load web/src/cypher/*.cypher the way the browser worker does, for Node.
import { readFileSync, readdirSync } from 'node:fs';
const dir = new URL('../src/cypher/', import.meta.url);
export function loadQueries() {
  const Q = {};
  for (const f of readdirSync(dir)) if (f.endsWith('.cypher')) Q[f.replace('.cypher', '')] = readFileSync(new URL(f, dir), 'utf8');
  for (const f of readdirSync(new URL('build/', dir))) Q[`build/${f.replace('.cypher', '')}`] = readFileSync(new URL(`build/${f}`, dir), 'utf8');
  for (const f of readdirSync(new URL('live/', dir))) Q[`live/${f.replace('.cypher', '')}`] = readFileSync(new URL(`live/${f}`, dir), 'utf8');
  return Q;
}
