// trains on two lines, joined by a transfer
MATCH (ta:Trip)-[eA:STOPS_AT]->(s:Stop)
WHERE eA.ra IS NOT NULL
  // a very late train has no planned link
  AND ($all OR eA.ra <= eA.sa + 900)
MATCH (s)-[x:TRANSFER]->(s2:Stop)
      <-[eB:STOPS_AT]-(tb:Trip)
WHERE ($all OR ta.line <> tb.line)
  AND eB.sd IS NOT NULL
  // only origins may use timetable times
  AND (eB.rd IS NOT NULL OR (NOT $all
    AND eB.seq = tb.first_seq))
  AND eB.sd >= eA.sa + x.min_time
  AND eB.sd <= eA.sa + 1800
  // ...but is missed live
  AND coalesce(eB.rd, CASE WHEN $all
    THEN null ELSE eB.sd END)
      < eA.ra + x.min_time
MATCH (ta)-[:ON]->(la:Line)
MATCH (tb)-[:ON]->(lb:Line)
WHERE la <> lb
// first timetable train to this destination
WITH *
WHERE ($all OR NOT EXISTS {
    MATCH (tp:Trip
      {headsign: tb.headsign})
          -[ep:STOPS_AT]->(pp:Stop)
          <-[xp:TRANSFER]-(s)
    WHERE ep.sd >= eA.sa + xp.min_time
      AND (ep.sd < eB.sd OR
        (ep.sd = eB.sd AND tp.id < tb.id))
  })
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
// the second train reaches somewhere new
WITH *
WHERE ($all OR EXISTS {
    MATCH (tb)-[e3:STOPS_AT]->(p3:Stop)
    WHERE e3.seq > eB.seq
    WITH *
    WHERE NOT EXISTS {
        MATCH (ta)-[e4:STOPS_AT]->(p4:Stop)
        WHERE e4.seq > eA.seq
          AND p4.station = p3.station
      }
  })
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
