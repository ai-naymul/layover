UNWIND $rows AS x
MATCH (:Trip {id: $tb})
      -[e:STOPS_AT]->(:Stop {id: x.s})
WHERE e.seq = x.seq OR
  (e.seq IS NULL AND x.seq IS NULL)
SET e.ra = x.ra, e.rd = x.rd
