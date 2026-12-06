// vector: alerts in force that mean
// the same thing as the question
MATCH (a:Alert)
SEARCH a IN (VECTOR INDEX av FOR $q
  WHERE a.active_from <= $t
    AND a.active_to >= $t
  LIMIT 5) SCORE AS rel
// graph: the stops it names, and trains
// of other lines leaving them this hour
OPTIONAL MATCH (a)-[:AFFECTS]->(s:Stop)
OPTIONAL MATCH (s)-[:TRANSFER]-(s2:Stop)
      <-[e:STOPS_AT]-(t:Trip)
      -[:ON]->(l:Line)
  WHERE NOT EXISTS { (s)-[:ON_LINE]->(l) }
    AND e.rd >= $t AND e.rd < $t + 3600
WITH a, rel,
  collect(DISTINCT s.id) AS stops,
  collect(DISTINCT [s2.id, l.id]) AS links,
  count(DISTINCT t) AS trains
RETURN a.id AS id, a.header AS header,
  a.effect AS effect,
  round(rel, 3) AS score,
  stops, links, trains,
  COLLECT {
    MATCH (a)-[:AFFECTS]->(l2:Line)
    RETURN l2.id
  } AS lines
ORDER BY score DESC
