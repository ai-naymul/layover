// what if the connecting train waits
// $hold seconds at the transfer?
MATCH (tb:Trip {id: $tb})
      -[e:STOPS_AT]->(:Stop)
WHERE e.seq >= $seq
SET e.rd = CASE
      WHEN e.rd IS NOT NULL
      THEN e.rd + $hold
      WHEN e.seq = tb.first_seq
        AND e.sd IS NOT NULL
      THEN e.sd + $hold
      ELSE null END,
    e.ra = CASE WHEN e.seq > $seq
      AND e.ra IS NOT NULL
      THEN e.ra + $hold ELSE e.ra END
