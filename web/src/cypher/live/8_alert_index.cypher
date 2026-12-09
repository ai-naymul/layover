CREATE FULLTEXT INDEX at IF NOT EXISTS
FOR (a:Alert) ON EACH [a.header]
OPTIONS {indexConfig:
  {`fulltext.analyzer`: 'english'}}
