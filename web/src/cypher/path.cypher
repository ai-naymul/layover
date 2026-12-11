MATCH (ta:Trip {id: $ta})-[p:PLANS]
      ->(tb:Trip {id: $tb})
WHERE p.a = $stop_a AND p.b = $stop_b
  AND p.sa = $sa AND p.sd = $sd
  AND (p.seq_a = $seq_a OR
    (p.seq_a IS NULL AND $seq_a IS NULL))
  AND (p.seq_b = $seq_b OR
    (p.seq_b IS NULL AND $seq_b IS NULL))
MATCH (ta)-[a:STOPS_AT]
      ->(s:Stop {id: p.a})
WHERE a.sa = p.sa AND a.ra = $ra
  AND (a.seq = p.seq_a OR
    (a.seq IS NULL AND p.seq_a IS NULL))
MATCH (tb)-[b:STOPS_AT]
      ->(s2:Stop {id: p.b})
WHERE b.sd = p.sd
  AND coalesce(b.rd, b.sd) = $rd
  AND (b.seq = p.seq_b OR
    (b.seq IS NULL AND p.seq_b IS NULL))
MATCH (s)-[x:TRANSFER]->(s2)
WHERE x.min_time = p.walk
MATCH (ta)-[onA:ON]->(la:Line),
      (tb)-[onB:ON]->(lb:Line)
// separate clauses: on a same-platform
// change s and s2 share one AT edge
MATCH (s)-[atA:AT]->(sa:Station)
MATCH (s2)-[atB:AT]->(sb:Station)
// next chance: the rule in missed.cypher
WITH *, COLLECT {
  MATCH (s)-[xn:TRANSFER]->(sn:Stop)
        <-[en:STOPS_AT]-(tn:Trip)
        -[onN:ON]->(ln:Line)
  WHERE tn <> tb AND tn <> ta
    AND NOT coalesce(en.skipped, false)
    AND coalesce(en.rd, en.sd)
      >= a.ra + xn.min_time
    AND CASE WHEN size(b.rest) = 0
      THEN tn.headsign = tb.headsign
        AND ln = lb
      ELSE b.rest[0] IN en.rest
        AND b.rest[size(b.rest) - 1]
          IN en.rest END
  MATCH (sn)-[atN:AT]->(st:Station)
  RETURN {nodes: [tn, ln, sn, st],
    links: [[xn, s, sn], [en, tn, sn],
      [onN, tn, ln], [atN, sn, st]],
    trip: id(tn), stop: id(sn),
    station: id(st)} AS n
  ORDER BY coalesce(en.rd, en.sd)
  LIMIT 1
}[0] AS next
WITH [ta, la, s, sa, s2, sb, tb, lb]
    + coalesce(next.nodes, []) AS nodes,
  [[onA, ta, la], [a, ta, s],
   [atA, s, sa], [x, s, s2],
   [atB, s2, sb], [b, tb, s2],
   [onB, tb, lb], [p, ta, tb]]
    + coalesce(next.links, []) AS links,
  {feeder: id(ta), arrival: id(s),
   connecting: id(s2), missed: id(tb),
   next: next.trip, nextStop: next.stop,
   nextStation: next.station} AS roles
UNWIND nodes AS n
WITH collect(DISTINCT n) AS nodes,
  links, roles
UNWIND links AS link
WITH nodes, collect(DISTINCT link) AS links,
  roles
RETURN [n IN nodes | {id: id(n),
  labels: labels(n),
  properties: properties(n)}] AS nodes,
  [l IN links | {id: id(l[0]),
    type: type(l[0]), source: id(l[1]),
    target: id(l[2]),
    properties: properties(l[0])}]
    AS relationships,
  roles
