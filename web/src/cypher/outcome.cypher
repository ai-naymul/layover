// Truth uses recorded walking routes.
MATCH (ta:Trip {id: $ta}),
      (tb:Trip {id: $tb})
WITH ta, tb, COLLECT {
  MATCH (ta)-[a:TRUTH_AT]->(s:Stop)
        -[x:TRANSFER]->(p:Stop)
        <-[b:TRUTH_AT]-(tb)
  MATCH (s)-[:AT]->(st:Station),
        (p)-[:AT]->(pt:Station)
  WITH *, a.oa IS NOT NULL
    AND b.od IS NOT NULL AS observed
  WITH *, CASE WHEN observed THEN a.oa
    ELSE a.fa END AS arr,
    CASE WHEN observed THEN b.od
    ELSE b.fd END AS dep
  RETURN {a: arr, d: dep, walk: x.min_time,
    margin: dep - arr - x.min_time,
    at: st.name, dest: pt.name,
    observed: observed, oa: a.oa, fa: a.fa,
    od: b.od, fd: b.fd,
    origin: EXISTS {
      MATCH (tb)-[e:STOPS_AT]->(p)
      WHERE e.seq = tb.first_seq
    }} AS route
  ORDER BY dep - arr - x.min_time DESC
} AS routes
// every walk the timetable allows, by
// platform: each end needs recorded times,
// unless the train was recorded at an
// unscheduled platform there (track change)
WITH routes, COLLECT {
  MATCH (ta)-[:STOPS_AT]->(s:Stop)
        -[:TRANSFER]->(p:Stop)
        <-[:STOPS_AT]-(tb)
  MATCH (s)-[:AT]->(st:Station),
        (p)-[:AT]->(pt:Station)
  WITH s, p, st, pt,
    EXISTS { MATCH (ta)-[x:TRUTH_AT]->(s)
      WHERE coalesce(x.oa, x.fa) IS NOT NULL
    } OR (NOT EXISTS {
      MATCH (ta)-[:TRUTH_AT]->(s) }
    AND EXISTS {
      MATCH (ta)-[:TRUTH_AT]->(o:Stop)
            -[:AT]->(st)
      WHERE NOT EXISTS {
        (ta)-[:STOPS_AT]->(o) } }) AS aDone,
    EXISTS { MATCH (tb)-[y:TRUTH_AT]->(p)
      WHERE coalesce(y.od, y.fd) IS NOT NULL
    } OR (NOT EXISTS {
      MATCH (tb)-[:TRUTH_AT]->(p) }
    AND EXISTS {
      MATCH (tb)-[:TRUTH_AT]->(o:Stop)
            -[:AT]->(pt)
      WHERE NOT EXISTS {
        (tb)-[:STOPS_AT]->(o) } }) AS bDone
  WHERE NOT (aDone AND bDone)
  RETURN s.id + '>' + p.id
} AS missing
WITH routes, missing,
  [r IN routes WHERE r.a IS NOT NULL
    AND r.d IS NOT NULL] AS known
WITH routes, known, known[0] AS best,
  missing
WITH routes, known, best, missing,
  abs(best.oa - best.fa) > 120
    OR abs(best.od - best.fd) > 120
    AS disputed
RETURN CASE
  WHEN disputed THEN 'disputed'
  WHEN best.margin >= 0 THEN 'false alarm'
  WHEN size(known) < size(routes)
    OR size(known) = 0
    OR size(missing) > 0 THEN 'unknown'
  ELSE 'came true' END AS outcome,
  CASE WHEN best IS NULL THEN null ELSE
    {a: best.a, d: best.d, walk: best.walk,
     margin: best.margin, at: best.at,
     dest: best.dest} END AS final,
  CASE WHEN best IS NULL THEN null
    WHEN best.margin >= 0 THEN
      CASE WHEN best.a > best.d THEN best.a
        ELSE best.d END
    ELSE reduce(latest = 0, r IN known |
      CASE WHEN r.a > latest
        AND r.a >= r.d THEN r.a
        WHEN r.d > latest THEN r.d
        ELSE latest END)
    END AS resolveAt,
  CASE WHEN disputed THEN
    {oa: best.oa, fa: best.fa,
     od: best.od, fd: best.fd,
     origin: best.origin} ELSE null END
    AS dispute,
  all(r IN routes WHERE r.observed)
    AS observed
