// meaning and words at once: the alerts
// in force that best match the question
// by vector and by full-text, fused in
// one SEARCH (Relate preview:
// hybrid-search)
MATCH (a:Alert)
SEARCH a IN (COMBINE (
    VECTOR INDEX av FOR $q
      WHERE a.active_from <= $t
        AND a.active_to >= $t
      LIMIT 20,
    FULLTEXT INDEX at FOR $text
      LIMIT 20)
  USING WRRF LIMIT 10) SCORE AS rel
WITH a, rel
WHERE a.active_from <= $t
  AND a.active_to >= $t
WITH a, rel ORDER BY rel DESC LIMIT 5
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
  rel AS score,
  stops, links, trains,
  COLLECT {
    MATCH (a)-[:AFFECTS]->(l2:Line)
    RETURN l2.id
  } AS lines
ORDER BY score DESC
