UNWIND $rows AS x
MATCH (t:Trip {id: x.t}), (s:Stop {id: x.s})
CREATE (t)-[:STOPS_AT {seq: x.seq,
  fa: x.fa, fd: x.fd, oa: x.oa, od: x.od, truth: x.truth,
  rest: x.rest,
  sa: CASE WHEN x.sa IS NULL THEN null ELSE t.mid + x.sa END,
  sd: CASE WHEN x.sd IS NULL THEN null ELSE t.mid + x.sd END}]->(s)
