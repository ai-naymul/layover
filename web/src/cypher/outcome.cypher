// Truth uses routes present in the recording.
MATCH (ta:Trip {id: $ta}),
      (tb:Trip {id: $tb})
WITH COLLECT {
  MATCH (ta)-[a:STOPS_AT]->(s:Stop)
        -[x:TRANSFER]->(p:Stop)
        <-[b:STOPS_AT]-(tb)
  MATCH (s)-[:AT]->(st:Station),
        (p)-[:AT]->(pt:Station)
  WHERE a.truth AND b.truth
  WITH *, a.oa IS NOT NULL
    AND b.od IS NOT NULL AS observed
  WITH *, CASE WHEN observed THEN a.oa
    ELSE a.fa END AS arr,
    CASE WHEN observed THEN b.od
    ELSE b.fd END AS dep
  RETURN {a: arr, d: dep, walk: x.min_time,
    margin: dep - arr - x.min_time,
    at: st.name, dest: pt.name,
    observed: observed} AS route
  ORDER BY dep - arr - x.min_time DESC
} AS routes
WITH routes,
  [r IN routes WHERE r.a IS NOT NULL
    AND r.d IS NOT NULL] AS known
WITH routes, known, known[0] AS best
RETURN CASE
  WHEN best.margin >= 0 THEN 'false alarm'
  WHEN size(known) < size(routes)
    OR size(known) = 0 THEN 'unknown'
  ELSE 'came true' END AS outcome,
  CASE WHEN best IS NULL THEN null ELSE
    {a: best.a, d: best.d, walk: best.walk,
     margin: best.margin, at: best.at,
     dest: best.dest} END AS final,
  CASE WHEN best IS NULL THEN null
    WHEN best.a > best.d THEN best.a
    ELSE best.d END AS resolveAt,
  all(r IN routes WHERE r.observed)
    AS observed
