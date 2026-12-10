// Match whole station names in typed words.
MATCH (st:Station)
WITH st, replace(replace(replace(
  replace(toLower(st.name), '/', ' '),
  '-', ' '), '.', ''), "'", '') AS name
WHERE (' ' + $stationText + ' ')
  CONTAINS (' ' + name + ' ')
RETURN st.id AS id, st.name AS name
ORDER BY size(st.name) DESC, st.id
