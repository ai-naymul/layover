UNWIND $rows AS x
MATCH (a:Stop {id: x.a}), (b:Stop {id: x.b})
CREATE (a)-[:TRANSFER {min_time: x.min_time}]->(b)
