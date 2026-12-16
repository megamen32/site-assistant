-- PostgreSQL, synthetic fixture only. Inputs are intentionally out of order.
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE goals (
  project text, task text, visit text, object_key text, expected text,
  opened int, deadline int, PRIMARY KEY (project,task)
);
INSERT INTO goals VALUES
  ('a','copy','v1','old','downloaded',10,40),
  ('a','issue','v1','new','issued',10,40),
  ('a','pay','v2','new','paid',10,40),
  ('b','pay','v2','new','paid',10,40);
CREATE TEMP TABLE signals (
  project text, event_id int, task text, object_key text, kind text,
  source text, occurred int, result text
);
INSERT INTO signals VALUES
  ('a',1,'copy','old','downloaded','site',20,'verified'),
  ('a',1,'copy','old','downloaded','site',20,'verified'),
  ('a',2,'pay','new','paid','assistant',18,'verified'),
  ('a',3,'pay','new','issued','site',17,'verified'),
  ('a',4,'pay','other','paid','site',20,'verified'),
  ('a',5,'pay','new','paid','site',40,'verified'),
  ('a',6,'pay','new','paid','site',9,'verified'),
  ('a',7,'issue','new','issued','site',12,'verified'),
  ('b',2,'pay','new','paid','site',20,'verified');

-- 'site' represents a previously authenticated receipt, never a browser claim.
-- Only exact duplicates are present here; a reused id with changed payload
-- must be rejected before the event enters this projection.
CREATE TEMP VIEW outcomes AS
SELECT g.project, g.task, g.visit,
  CASE count(DISTINCT s.result)
    WHEN 0 THEN 'unknown'
    WHEN 1 THEN min(s.result)
    ELSE 'conflict'
  END AS outcome
FROM goals g LEFT JOIN signals s
  ON (s.project,s.task,s.object_key,s.kind) = (g.project,g.task,g.object_key,g.expected)
  AND s.source = 'site' AND s.result IN ('verified','failed')
  AND s.occurred >= g.opened AND s.occurred < g.deadline
GROUP BY g.project, g.task, g.visit;

DO $$ BEGIN
  IF (SELECT count(*) FROM outcomes WHERE project='a' AND outcome='verified') <> 2
    OR (SELECT count(DISTINCT visit) FROM outcomes WHERE project='a' AND outcome='verified') <> 1
    OR (SELECT count(*) FROM outcomes) <> 4
    OR (SELECT outcome FROM outcomes WHERE project='a' AND task='pay') IS DISTINCT FROM 'unknown'
    OR (SELECT outcome FROM outcomes WHERE project='b') IS DISTINCT FROM 'verified'
  THEN RAISE EXCEPTION 'task/visit or evidence mismatch'; END IF;
END $$;
SELECT * FROM outcomes ORDER BY project,task;
INSERT INTO signals VALUES ('a',8,'pay','new','paid','site',30,'failed');
DO $$ BEGIN
  IF (SELECT outcome FROM outcomes WHERE project='a' AND task='pay') IS DISTINCT FROM 'failed'
  THEN RAISE EXCEPTION 'late failure missing'; END IF;
END $$;
INSERT INTO signals VALUES ('a',9,'pay','new','paid','site',31,'verified');
DO $$ BEGIN
  IF (SELECT outcome FROM outcomes WHERE project='a' AND task='pay') IS DISTINCT FROM 'conflict'
  THEN RAISE EXCEPTION 'conflict hidden by last-write-wins'; END IF;
END $$;
ROLLBACK;
