// what if the connecting train waits
// $hold seconds at the transfer?
MATCH (tb:Trip {id: $tb})
      -[e:STOPS_AT]->(:Stop)
WHERE e.seq >= $seq
SET e.rd = CASE
      WHEN coalesce(e.rd, e.sd) IS NOT NULL
      THEN coalesce(e.rd, e.sd) + $hold
      ELSE null END,
    e.ra = CASE WHEN e.seq > $seq
      AND e.ra IS NOT NULL
      THEN e.ra + $hold ELSE e.ra END
