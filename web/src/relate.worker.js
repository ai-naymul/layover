// Relate WASM in a worker — builds the graph store in-browser and runs the cascade + hybrid.
// Off the main thread so the map stays buttery (apple-design: never block the input path).
import init, { RelateDb } from '@relate/relate-wasm';
import wasmUrl from '@relate/relate-wasm/relate_bg.wasm?url';

let db;
const rows = (q, p) => (JSON.parse(db.execute(q, p ? JSON.stringify(p) : undefined)).rows) ?? [];

const CASCADE = `
MATCH (ta:Trip)-[eA:STOPS_AT]->(s:Stop)
WHERE eA.sa IS NOT NULL AND eA.ra IS NOT NULL
MATCH (s)-[x:TRANSFER]->(s2:Stop)<-[eB:STOPS_AT]-(tb:Trip)
WHERE tb <> ta AND tb.route <> ta.route AND eB.sd IS NOT NULL AND eB.rd IS NOT NULL
  AND eB.sd >= eA.sa + x.min_time AND eB.sd - eA.sa <= 1800
  AND eB.rd < eA.ra + x.min_time
RETURN s.name AS at, s.lon AS lon, s.lat AS lat, s2.name AS dest,
       ta.route AS feeder, tb.route AS connect,
       (eA.ra + x.min_time - eB.rd) AS short_by
ORDER BY short_by DESC LIMIT 60`;

// the hybrid: vector SEARCH on alerts + graph traversal to the affected corridor, ONE statement
const HYBRID = `
MATCH (a:Alert)
SEARCH a IN (VECTOR INDEX av FOR $q LIMIT 4) SCORE AS rel
OPTIONAL MATCH (a)-[:AFFECTS]->(s:Stop)
WITH a, rel, collect(DISTINCT {name:s.name, lon:s.lon, lat:s.lat}) AS stops
RETURN a.header AS header, round(rel,3) AS score, stops ORDER BY score DESC`;

async function build(data) {
  await init(wasmUrl);
  db = new RelateDb();
  rows(`UNWIND $r AS x MERGE (s:Stop {id:x.id}) SET s.name=x.name, s.lat=x.lat, s.lon=x.lon`, { r: data.stops });
  rows(`UNWIND $r AS x MATCH (a:Stop {id:x.a}),(b:Stop {id:x.b}) MERGE (a)-[:TRANSFER {min_time:x.min_time}]->(b)`, { r: data.transfers });
  for (let i = 0; i < data.trips.length; i += 2000) {
    rows(`UNWIND $r AS x MERGE (t:Trip {id:x.trip}) SET t.route=x.route
          WITH x,t MATCH (s:Stop {id:x.stop})
          MERGE (t)-[e:STOPS_AT {seq:x.seq}]->(s) SET e.sa=x.sa, e.sd=x.sd, e.ra=x.ra, e.rd=x.rd`,
      { r: data.trips.slice(i, i + 2000) });
  }
  rows(`UNWIND $r AS x CREATE (a:Alert {id:x.id, header:x.header, embedding: vector(x.emb,384,FLOAT32)})`, { r: data.alerts });
  rows("CREATE VECTOR INDEX av IF NOT EXISTS FOR (a:Alert) ON (a.embedding) OPTIONS {indexConfig:{`vector.dimensions`:384,`vector.similarity_function`:'cosine'}}");
  rows(`UNWIND $r AS x UNWIND x.stops AS sid MATCH (a:Alert {id:x.id}),(s:Stop {id:sid}) MERGE (a)-[:AFFECTS]->(s)`, { r: data.alerts });
  const v = rows(`CALL dbms.components()`).find((c) => c.name === 'Relate');
  return { stops: rows(`MATCH (s:Stop) RETURN count(s) AS n`)[0].n, version: v?.versions?.[0] };
}

self.onmessage = async (e) => {
  const { id, type, payload } = e.data;
  try {
    let result;
    if (type === 'build') result = await build(payload);
    else if (type === 'cascade') result = rows(CASCADE);
    else if (type === 'hybrid') result = rows(HYBRID, { q: payload.qvec });
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err) });
  }
};
