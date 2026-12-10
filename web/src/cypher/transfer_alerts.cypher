// alerts in force at either station of
// the transfer that affect the walk
MATCH (:Stop {id: $stop_a})
      -[:AT]->(sa:Station)
MATCH (:Stop {id: $stop_b})
      -[:AT]->(sb:Station)
MATCH (a:Alert)-[:AFFECTS]->(:Stop)
      -[:AT]->(st:Station)
WHERE st.id IN [sa.id, sb.id]
  AND a.active_from <= $t
  AND a.active_to >= $t
  AND a.effect IN ['ACCESSIBILITY_ISSUE',
    'STATION_CLOSURE', 'STOP_CLOSURE',
    'STOP_MOVED']
RETURN DISTINCT a.id AS id,
  a.header AS header,
  a.effect AS effect, st.name AS at
ORDER BY at, id
LIMIT 3
