export const STARTERS = [
  ['Missed connections right now', (queries) => queries.missed],
  ['Transfers at Downtown Crossing', () => `MATCH (st:Station
  {name: 'Downtown Crossing'})
MATCH (st)<-[:AT]-(s:Stop)
      -[x:TRANSFER]->(s2:Stop)
MATCH (s2)-[:AT]->(st2:Station)
MATCH (s)-[:ON_LINE]->(l1:Line),
      (s2)-[:ON_LINE]->(l2:Line)
WHERE l1 <> l2
RETURN DISTINCT l1.name AS from_line,
  l2.name AS to_line, st2.name AS at,
  x.min_time AS walk_seconds
ORDER BY walk_seconds`],
  ['Trains running at least 5 minutes late', () => `MATCH (t:Trip)-[e:STOPS_AT]->(s:Stop),
      (t)-[:ON]->(l:Line)
WHERE e.ra IS NOT NULL AND e.sa IS NOT NULL
  AND e.ra - e.sa >= 300
RETURN l.name AS line, t.headsign AS to,
  max(e.ra - e.sa) / 60 AS minutes_late
ORDER BY minutes_late DESC LIMIT 20`],
  ['Stations where lines meet', () => `MATCH (st:Station)<-[:AT]-(:Stop)
      -[:ON_LINE]->(l:Line)
WITH st, collect(DISTINCT l.name) AS lines
WHERE size(lines) > 1
RETURN st.name AS station, lines
ORDER BY size(lines) DESC`],
];

