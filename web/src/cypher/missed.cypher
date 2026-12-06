// trains on two lines, joined by a transfer
MATCH (ta:Trip)-[eA:STOPS_AT]->(s:Stop)
      -[x:TRANSFER]->(s2:Stop)
      <-[eB:STOPS_AT]-(tb:Trip),
      (ta)-[:ON]->(la:Line),
      (tb)-[:ON]->(lb:Line)
WHERE la <> lb
  AND eA.ra IS NOT NULL
  AND eB.rd IS NOT NULL
  // the transfer works on the timetable...
  AND eB.sd >= eA.sa + x.min_time
  AND eB.sd <= eA.sa + 1800
  // ...but is missed live, by every route
  AND eB.rd < eA.ra + x.min_time
  AND NOT EXISTS {
    MATCH (ta)-[e1:STOPS_AT]->(:Stop)
          -[x2:TRANSFER]->(:Stop)
          <-[e2:STOPS_AT]-(tb)
    WHERE e1.ra IS NOT NULL
      AND e2.rd >= e1.ra + x2.min_time
  }
MATCH (s)-[:AT]->(sa:Station),
      (s2)-[:AT]->(sb:Station)
// the rider's next chance on the line
// they missed, from the same station
RETURN ta.id AS ta, tb.id AS tb,
  la.id AS feeder, lb.id AS connect,
  ta.headsign AS feeder_to,
  tb.headsign AS connect_to,
  sa.name AS at, sb.name AS dest,
  s.id AS stop_a, s2.id AS stop_b,
  eA.seq AS seq_a, eB.seq AS seq_b,
  x.min_time AS walk,
  eA.sa AS sa, eA.ra AS ra,
  eB.sd AS sd, eB.rd AS rd,
  eA.ra + x.min_time - eB.rd AS short_by,
  COLLECT {
    MATCH (sb)<-[:AT]-(:Stop)
          <-[en:STOPS_AT]-(tn:Trip)
          -[:ON]->(lb)
    WHERE tn <> tb
      AND tn.direction = tb.direction
      AND coalesce(en.rd, en.sd)
          >= eA.ra + x.min_time
    RETURN {trip: tn.id,
      dep: coalesce(en.rd, en.sd),
      live: en.rd IS NOT NULL}
    ORDER BY coalesce(en.rd, en.sd)
    LIMIT 1
  }[0] AS next
