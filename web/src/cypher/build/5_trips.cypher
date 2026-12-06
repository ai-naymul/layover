UNWIND $rows AS x
MATCH (l:Line {id: x.line})
CREATE (:Trip {id: x.id, direction: x.direction, headsign: x.headsign, added: x.added, mid: x.mid})-[:ON]->(l)
