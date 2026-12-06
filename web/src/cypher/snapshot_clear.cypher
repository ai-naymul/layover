MATCH ()-[e:STOPS_AT]->()
WHERE e.ra IS NOT NULL OR e.rd IS NOT NULL
SET e.ra = null, e.rd = null
