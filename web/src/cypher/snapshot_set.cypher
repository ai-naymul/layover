UNWIND $rows AS x
MATCH (t:Trip {id: x.t})-[e:STOPS_AT]->(s:Stop {id: x.s})
SET e.ra = x.ra, e.rd = x.rd
