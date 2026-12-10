MATCH (:Trip {id: $tb})
      -[e:STOPS_AT]->(s:Stop)
RETURN s.id AS s, e.seq AS seq,
  e.ra AS ra, e.rd AS rd
