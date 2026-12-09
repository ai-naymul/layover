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
  // a journey: the second train reaches a
  // station the first one does not ($all
  // keeps every pair, as the benchmark
  // scores them)
  AND ($all OR EXISTS {
    MATCH (tb)-[e3:STOPS_AT]->(:Stop)
          -[:AT]->(d:Station)
    WHERE e3.seq > eB.seq
      AND NOT EXISTS {
        MATCH (ta)-[e4:STOPS_AT]->(:Stop)
              -[:AT]->(d)
        WHERE e4.seq > eA.seq
      }
  })
MATCH (s)-[:AT]->(sa:Station),
      (s2)-[:AT]->(sb:Station)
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
  // the rider's next chance: the next
  // train to the same destination, from
  // any platform they can walk to
  COLLECT {
    MATCH (s)-[x3:TRANSFER]->(p:Stop)
          <-[en:STOPS_AT]-(tn:Trip)
          -[:ON]->(lb)
    MATCH (p)-[:AT]->(sn:Station)
    WHERE tn <> tb
      AND tn.headsign = tb.headsign
      AND coalesce(en.rd, en.sd)
          >= eA.ra + x3.min_time
    RETURN {trip: tn.id,
      dep: coalesce(en.rd, en.sd),
      live: en.rd IS NOT NULL,
      at: sn.name, to: tn.headsign,
      walk: x3.min_time}
    ORDER BY coalesce(en.rd, en.sd)
    LIMIT 1
  }[0] AS next
