UNWIND $rows AS x
MATCH (t:Trip {id: x.t}), (s:Stop {id: x.s})
CREATE (t)-[:TRUTH_AT {fa: x.fa, fd: x.fd,
  oa: x.oa, od: x.od}]->(s)
