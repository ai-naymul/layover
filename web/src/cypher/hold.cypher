// what if the connecting train waits
// $hold seconds at the transfer?
MATCH (tb:Trip {id: $tb})
      -[e:STOPS_AT]->(:Stop)
WHERE e.seq >= $seq AND e.rd IS NOT NULL
SET e.rd = e.rd + $hold,
    e.ra = CASE WHEN e.seq > $seq
      AND e.ra IS NOT NULL
      THEN e.ra + $hold ELSE e.ra END
