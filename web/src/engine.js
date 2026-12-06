// The Relate side of Layover: build the graph store from the demo payload, then run the two
// queries the UI is built on. Pure functions over a RelateDb, so the browser worker and the Node
// test (web/test/engine.test.mjs) run exactly the same Cypher.

export function q(db, cypher, params) {
  const out = JSON.parse(db.execute(cypher, params ? JSON.stringify(params) : undefined));
  if (out.error) throw new Error(`${out.error.message || JSON.stringify(out.error)}\n${cypher}`);
  return out.rows ?? [];
}

export function buildStore(db, data) {
  q(db, `UNWIND $r AS x MERGE (s:Stop {id:x.id}) SET s.name=x.name, s.lat=x.lat, s.lon=x.lon, s.routes=x.routes`,
    { r: data.stops.map((s) => ({ ...s, routes: s.routes ?? [] })) });
  q(db, `UNWIND $r AS x MATCH (a:Stop {id:x.a}),(b:Stop {id:x.b}) MERGE (a)-[:TRANSFER {min_time:x.min_time}]->(b)`, { r: data.transfers });
  for (let i = 0; i < data.trips.length; i += 2000) {
    q(db, `UNWIND $r AS x MERGE (t:Trip {id:x.trip}) SET t.route=x.route
           WITH x,t MATCH (s:Stop {id:x.stop})
           MERGE (t)-[e:STOPS_AT {seq:x.seq}]->(s) SET e.sa=x.sa, e.sd=x.sd, e.ra=x.ra, e.rd=x.rd`,
      { r: data.trips.slice(i, i + 2000) });
  }
  // `subway` is indexed alongside the embedding so the vector SEARCH can filter on it
  const alerts = data.alerts.map((a) => ({ id: a.id, header: a.header, emb: a.emb, stops: a.stops, subway: a.stops.length > 0 }));
  q(db, `UNWIND $r AS x CREATE (a:Alert {id:x.id, header:x.header, subway:x.subway, embedding: vector(x.emb,384,FLOAT32)})`, { r: alerts });
  q(db, "CREATE VECTOR INDEX av IF NOT EXISTS FOR (a:Alert) ON (a.embedding) WITH [a.subway] OPTIONS {indexConfig:{`vector.dimensions`:384,`vector.similarity_function`:'cosine'}}");
  q(db, `UNWIND $r AS x UNWIND x.stops AS sid MATCH (a:Alert {id:x.id}),(s:Stop {id:sid}) MERGE (a)-[:AFFECTS]->(s)`, { r: alerts });
  const v = q(db, `CALL dbms.components()`).find((c) => c.name === 'Relate');
  return {
    version: v?.versions?.[0],
    stops: q(db, `MATCH (s:Stop) RETURN count(s) AS n`)[0].n,
    transfers: q(db, `MATCH ()-[x:TRANSFER]->() RETURN count(x) AS n`)[0].n,
    trips: q(db, `MATCH (t:Trip) RETURN count(t) AS n`)[0].n,
    alerts: q(db, `MATCH (a:Alert) RETURN count(a) AS n`)[0].n,
  };
}

// A connection that works on the timetable (sd >= sa + walk) but is missed on the live feed
// (rd < ra + walk). sa/sd are seconds after service-day midnight; ra/rd are live POSIX times.
// Formatted narrow on purpose: the UI shows this exact text, and no line may clip.
export const CASCADE = `MATCH (ta:Trip)-[eA:STOPS_AT]->(s:Stop)
WHERE eA.sa IS NOT NULL
  AND eA.ra IS NOT NULL
MATCH (s)-[x:TRANSFER]->(s2:Stop)
      <-[eB:STOPS_AT]-(tb:Trip)
WHERE tb <> ta AND tb.route <> ta.route
  AND eB.sd IS NOT NULL
  AND eB.rd IS NOT NULL
  // connects on the timetable...
  AND eB.sd >= eA.sa + x.min_time
  AND eB.sd - eA.sa <= 1800
  // ...but is missed on the live feed
  AND eB.rd < eA.ra + x.min_time
  // ...on every route between the trains
  AND NOT EXISTS {
    MATCH (ta)-[e1:STOPS_AT]->(:Stop)
          -[x2:TRANSFER]->(:Stop)
          <-[e2:STOPS_AT]-(tb)
    WHERE e1.ra IS NOT NULL
      AND e2.rd >= e1.ra + x2.min_time
  }
RETURN ta.id AS ta, tb.id AS tb,
  ta.route AS feeder, tb.route AS connect,
  s.name AS at, s2.name AS dest,
  x.min_time AS walk,
  eA.sa AS sa, eA.ra AS ra,
  eB.sd AS sd, eB.rd AS rd,
  eA.ra + x.min_time - eB.rd AS short_by
ORDER BY short_by DESC LIMIT 200`;

export const cascade = (db) => q(db, CASCADE);

// Several transfer paths can join the same two trips (platform-to-platform at Downtown Crossing,
// or the walk to Park Street). Count each trip pair once and keep its closest call.
export function missedConnections(rows) {
  const best = new Map();
  for (const r of rows) {
    const k = `${r.ta}|${r.tb}`;
    if (!best.has(k) || r.short_by < best.get(k).short_by) best.set(k, r);
  }
  return [...best.values()].sort((a, b) => a.ra - b.ra || a.short_by - b.short_by);
}

// The hybrid, in one statement: vector SEARCH over alert text (filtered to alerts that touch the
// subway), then the graph: the stations each alert affects, and through each TRANSFER the trains
// on other lines that connect there in this window (where the disruption spills over).
export const HYBRID = `// vector: alerts that mean the same thing
MATCH (a:Alert)
SEARCH a IN (VECTOR INDEX av FOR $q
  WHERE a.subway = true LIMIT 4)
  SCORE AS rel
// graph: the stations each alert touches,
// and other lines' trains one TRANSFER away
OPTIONAL MATCH (a)-[:AFFECTS]->(s:Stop)
OPTIONAL MATCH (s)-[:TRANSFER]-(s2:Stop)
               <-[:STOPS_AT]-(t:Trip)
  WHERE NOT t.route IN s.routes
WITH a, rel,
  collect(DISTINCT s.name) AS stations,
  collect(DISTINCT CASE WHEN t IS NULL
    THEN null ELSE [s2.name, t.route]
    END) AS links,
  count(DISTINCT t) AS trains
RETURN a.id AS id, a.header AS header,
  round(rel, 3) AS score, stations,
  links, trains
ORDER BY score DESC`;

export const hybrid = (db, qvec) =>
  q(db, HYBRID, { q: qvec }).map((r) => ({ ...r, links: (r.links || []).filter(Boolean) }));
