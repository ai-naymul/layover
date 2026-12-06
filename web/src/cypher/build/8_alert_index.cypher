CREATE VECTOR INDEX av IF NOT EXISTS FOR (a:Alert) ON (a.embedding) WITH [a.active_from, a.active_to]
OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}};
CREATE FULLTEXT INDEX at IF NOT EXISTS FOR (a:Alert) ON EACH [a.header]
OPTIONS {indexConfig: {`fulltext.analyzer`: 'english'}}
