UNWIND $rows AS x
MATCH (st:Station {id: x.station})
CREATE (s:Stop {id: x.id, name: x.name, lat: x.lat, lon: x.lon})-[:AT]->(st)
WITH s, x
UNWIND x.lines AS lid
MATCH (l:Line {id: lid})
CREATE (s)-[:ON_LINE]->(l)
