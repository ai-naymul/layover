// Best route for each fixed train pair.
UNWIND $pairs AS pair
CALL { WITH pair
  MATCH (ta:Trip {id: pair.ta})
        -[a:STOPS_AT]->(s:Stop)
        -[x:TRANSFER]->(d:Stop)
        <-[b:STOPS_AT]-(tb:Trip
          {id: pair.tb})
  WHERE a.ra IS NOT NULL
    AND (b.rd IS NOT NULL OR
      b.seq = tb.first_seq)
  MATCH (s)-[:AT]->(st:Station),
        (ta)-[:ON]->(la:Line),
        (tb)-[:ON]->(lb:Line)
  RETURN st.name AS at, la.id AS feeder,
    lb.id AS connect, a.ra AS ra,
    coalesce(b.rd, b.sd) AS rd,
    a.ra + x.min_time
      - coalesce(b.rd, b.sd) AS short_by
  ORDER BY short_by LIMIT 1
}
RETURN pair.ta AS ta, pair.tb AS tb,
  at, feeder, connect, ra, rd, short_by
