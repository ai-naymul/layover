// Only interline transfer stops need plans.
MATCH (t:Trip)-[:STOPS_AT]->(s:Stop)
WITH s, collect(DISTINCT t.line) AS lines
SET s.plan_lines = lines;
MATCH (s:Stop)-[:TRANSFER]->(b:Stop)
WHERE any(a IN s.plan_lines WHERE
  any(c IN b.plan_lines WHERE a <> c))
SET s.plan_from = true;
MATCH (s:Stop)-[:TRANSFER]->(b:Stop)
WHERE s.plan_from
SET b.plan_to = true;
// Cache downstream stations inside Relate.
MATCH (t:Trip)-[n:STOPS_AT]->(s:Stop)
WITH t, collect({seq: n.seq,
  station: coalesce(s.station, 0)}) AS stops
MATCH (t)-[e:STOPS_AT]->(p:Stop)
WHERE p.plan_from OR p.plan_to
SET e.downstream = [n IN stops WHERE
  n.seq > e.seq | n.station];
// Keep equal departure-time / trip-ID paths
// together before choosing a destination.
MATCH (s:Stop)-[x:TRANSFER]->(b:Stop)
      <-[e:STOPS_AT]-(tb:Trip)
WHERE s.plan_from
  AND e.sd IS NOT NULL
  AND x.min_time IS NOT NULL
WITH s, tb.headsign AS dest, e.sd AS sd,
  tb.id AS id, tb.line AS line,
  max(e.sd - x.min_time) AS latest,
  collect({trip: tb, b: b.id, seq: e.seq,
    sd: e.sd, walk: x.min_time,
    after: e.downstream}) AS paths
ORDER BY sd, id
WITH s, dest,
  collect(DISTINCT line) AS lines,
  collect(latest) AS limits,
  collect(paths) AS options
MATCH (ta:Trip)-[eA:STOPS_AT]->(s)
WHERE eA.sa IS NOT NULL
  AND any(line IN lines WHERE
    line <> ta.line)
WITH s, dest, ta, eA, limits, options,
  eA.sa AS arrival
WITH s, ta, eA, options, arrival,
  CASE WHEN dest IS NULL THEN
    range(0, size(options) - 1)
  ELSE [[i IN range(0, size(limits) - 1)
    WHERE limits[i] >= arrival][0]]
  END AS chosen
UNWIND chosen AS i
WITH s, ta, eA, arrival, options[i] AS paths
WHERE i >= 0
UNWIND paths AS dep
WITH s, ta, eA, dep
WHERE ta.line <> dep.trip.line
  AND dep.sd >= arrival + dep.walk
  AND dep.sd <= arrival + 1800
WITH s, ta, eA, dep
WHERE any(st IN dep.after WHERE
  st = 0 OR NOT st IN eA.downstream)
WITH DISTINCT ta, dep.trip AS tb,
  s.id AS a, dep.b AS b, dep.walk AS walk,
  eA.seq AS seq_a, dep.seq AS seq_b,
  eA.sa AS sa, dep.sd AS sd
CREATE (ta)-[:PLANS {a: a, b: b,
  walk: walk, seq_a: seq_a,
  seq_b: seq_b, sa: sa, sd: sd}]->(tb);
MATCH ()-[e:STOPS_AT]->()
REMOVE e.downstream;
MATCH (s:Stop)
REMOVE s.plan_lines, s.plan_from, s.plan_to
