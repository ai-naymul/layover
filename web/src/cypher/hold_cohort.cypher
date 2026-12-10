// Freeze eligibility before changing times.
MATCH (ta:Trip)-[p:PLANS]->(tb:Trip)
WHERE ta.id = $held OR tb.id = $held
MATCH (ta)-[a:STOPS_AT]->(s:Stop),
      (tb)-[b:STOPS_AT]->(d:Stop)
WHERE s.id = p.a AND d.id = p.b
  AND a.sa = p.sa AND b.sd = p.sd
  AND (a.seq = p.seq_a OR
    (a.seq IS NULL AND p.seq_a IS NULL))
  AND (b.seq = p.seq_b OR
    (b.seq IS NULL AND p.seq_b IS NULL))
  AND a.ra IS NOT NULL
  // impact counts late feeders too: the
  // 15-minute limit is for the board only
  // still actionable: riders who are
  // walking count until their train leaves
  AND coalesce(b.rd, b.sd) >= $at
  AND a.ra <= $at + 3600
  AND (b.rd IS NOT NULL OR
    b.seq = tb.first_seq)
RETURN DISTINCT ta.id AS ta, tb.id AS tb
