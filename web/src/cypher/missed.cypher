CALL {
  // Benchmark: all feasible pairs.
  MATCH (ta:Trip)-[eA:STOPS_AT]->(s:Stop)
  WHERE $all AND eA.ra IS NOT NULL
  MATCH (s)-[x:TRANSFER]->(s2:Stop)
        <-[eB:STOPS_AT]-(tb:Trip)
  WHERE eB.rd IS NOT NULL
    AND eB.sd >= eA.sa + x.min_time
    AND eB.sd <= eA.sa + 1800
    AND eB.rd < eA.ra + x.min_time
  RETURN ta, eA, s, x, s2, eB, tb
  UNION ALL
  // Planned once by Relate.
  MATCH (ta:Trip)-[p:PLANS]->(tb:Trip),
        (ta)-[eA:STOPS_AT]->(s:Stop)
  WHERE NOT $all
    AND s.id = p.a AND eA.sa = p.sa
    AND (eA.seq = p.seq_a OR
      (eA.seq IS NULL AND
        p.seq_a IS NULL))
    AND eA.ra IS NOT NULL
    AND eA.ra <= eA.sa + 900
  MATCH (tb)-[eB:STOPS_AT]
        ->(s2:Stop {id: p.b})
  WHERE eB.sd = p.sd
    AND (eB.seq = p.seq_b OR
      (eB.seq IS NULL AND
        p.seq_b IS NULL))
    AND (eB.rd IS NOT NULL OR
      eB.seq = tb.first_seq)
    AND coalesce(eB.rd, eB.sd)
      < eA.ra + p.walk
  MATCH (s)-[x:TRANSFER]->(s2)
  WHERE x.min_time = p.walk
  RETURN ta, eA, s, x, s2, eB, tb
}
MATCH (ta)-[:ON]->(la:Line)
MATCH (tb)-[:ON]->(lb:Line)
WHERE la <> lb
// every walking route must miss
WITH *
WHERE NOT EXISTS {
    MATCH (ta)-[e1:STOPS_AT]->(p1:Stop)
    WHERE e1.ra IS NOT NULL
    MATCH (p1)-[x2:TRANSFER]->(:Stop)
          <-[e2:STOPS_AT]-(tb)
    WHERE coalesce(e2.rd, CASE WHEN $all
        THEN null ELSE e2.sd END)
          >= e1.ra + x2.min_time
      AND (e2.rd IS NOT NULL OR (NOT $all
        AND e2.seq = tb.first_seq))
  }
MATCH (s)-[:AT]->(sa:Station)
MATCH (s2)-[:AT]->(sb:Station)
RETURN ta.id AS ta, tb.id AS tb,
  la.id AS feeder, lb.id AS connect,
  ta.headsign AS feeder_to,
  tb.headsign AS connect_to,
  sa.name AS at, sb.name AS dest,
  s.id AS stop_a, s2.id AS stop_b,
  eA.seq AS seq_a, eB.seq AS seq_b,
  x.min_time AS walk,
  eA.sa AS sa, eA.ra AS ra,
  eB.sd AS sd,
  coalesce(eB.rd, CASE WHEN $all
    THEN null ELSE eB.sd END) AS rd,
  eB.rd IS NOT NULL AS predicted,
  eA.ra + x.min_time - coalesce(eB.rd,
    CASE WHEN $all THEN null
      ELSE eB.sd END) AS short_by,
  // the rider's next chance: the next
  // train on any line, from a platform
  // they can walk to, that stops at the
  // missed train's next station and
  // reaches its last one
  COLLECT {
    MATCH (s)-[x3:TRANSFER]->(p:Stop)
          <-[en:STOPS_AT]-(tn:Trip)
          -[:ON]->(ln:Line)
    WHERE tn <> tb AND tn <> ta
      AND NOT coalesce(en.skipped, false)
      AND coalesce(en.rd, en.sd)
          >= eA.ra + x3.min_time
      AND CASE WHEN size(eB.rest) = 0
        THEN tn.headsign = tb.headsign
          AND ln = lb
        ELSE eB.rest[0] IN en.rest
          AND eB.rest[size(eB.rest) - 1]
            IN en.rest END
    MATCH (p)-[:AT]->(sn:Station)
    RETURN {trip: tn.id, line: ln.id,
      stop: p.id,
      dep: coalesce(en.rd, en.sd),
      live: en.rd IS NOT NULL,
      at: sn.name, to: tn.headsign,
      walk: x3.min_time}
    ORDER BY coalesce(en.rd, en.sd)
    LIMIT 1
  }[0] AS next
