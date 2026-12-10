// your own words: the alerts in force
// whose text matches, by full-text index
CALL {
  MATCH (a:Alert)
  SEARCH a IN (FULLTEXT INDEX at FOR $text
    LIMIT 500) SCORE AS rel
  WHERE NOT $stationOnly
  RETURN a, rel
  UNION ALL
  MATCH (a:Alert)
  WHERE $stationOnly
  RETURN a, 0.0 AS rel
}
WITH a, rel
WHERE a.active_from <= $t
  AND a.active_to >= $t
  AND (size($stations) = 0 OR EXISTS {
    MATCH (a)-[:AFFECTS]->(:Stop)
          -[:AT]->(st:Station)
    WHERE st.id IN $stations
  })
WITH a, rel, CASE WHEN $transfer
  OR size($stations) > 0
  OR EXISTS {
    MATCH (s:Stop)-[:AT]->(st:Station)
    MATCH (s)-[:TRANSFER]-(:Stop)
    WHERE toLower($text)
      CONTAINS toLower(st.name)
  } THEN EXISTS {
    MATCH (a)-[:AFFECTS]->(s:Stop)
          -[:TRANSFER]-(p:Stop)
          -[:ON_LINE]->(l:Line)
    WHERE NOT EXISTS {
      (s)-[:ON_LINE]->(l)
    }
  } ELSE false END AS connected
ORDER BY connected DESC, rel DESC
LIMIT 5
// graph: the stops it names, the other
// lines a rider can walk to from them,
// and those lines' trains this hour
OPTIONAL MATCH (a)-[:AFFECTS]->(s:Stop)
OPTIONAL MATCH (s)-[:TRANSFER]-(s2:Stop)
      -[:ON_LINE]->(l:Line)
  WHERE NOT EXISTS { (s)-[:ON_LINE]->(l) }
WITH a, rel, connected,
  collect(DISTINCT s.id) AS stops,
  collect(DISTINCT [s2.id, l.id]) AS links
RETURN a.id AS id, a.header AS header,
  a.effect AS effect,
  rel AS score, connected,
  stops, links,
  size(COLLECT {
    MATCH (a)-[:AFFECTS]->(:Stop)
          -[:TRANSFER]-(p:Stop)
          <-[e:STOPS_AT]-(t:Trip)
          -[:ON]->(l3:Line)
    WHERE l3.id IN [x IN links | x[1]]
      AND coalesce(e.rd, e.sd) >= $t
      AND coalesce(e.rd, e.sd) < $t + 3600
    RETURN DISTINCT t.id
  }) AS trains,
  COLLECT {
    MATCH (a)-[:AFFECTS]->(l2:Line)
    RETURN l2.id
  } AS lines
ORDER BY connected DESC, score DESC
