UNWIND $rows AS x
MATCH (l:Line {id: x.line})
CREATE (:Trip {id: x.id, line: x.line, first_seq: x.first_seq, direction: x.direction, headsign: x.headsign, added: x.added, mid: x.mid})-[:ON]->(l)
