UNWIND $rows AS x
MATCH (ta:Trip {id: x.ta}), (tb:Trip {id: x.tb})
CREATE (ta)-[:PLANS {a: x.a, b: x.b, walk: x.walk,
  seq_a: x.seq_a, seq_b: x.seq_b, sa: x.sa, sd: x.sd}]->(tb)
