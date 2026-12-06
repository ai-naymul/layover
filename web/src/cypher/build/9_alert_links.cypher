UNWIND $rows AS x
MATCH (a:Alert {id: x.id})
UNWIND x.stops AS sid
MATCH (s:Stop {id: sid})
CREATE (a)-[:AFFECTS]->(s);
UNWIND $rows AS x
MATCH (a:Alert {id: x.id})
UNWIND x.lines AS lid
MATCH (l:Line {id: lid})
CREATE (a)-[:AFFECTS]->(l)
