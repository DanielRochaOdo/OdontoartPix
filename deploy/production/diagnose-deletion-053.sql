-- 053: read-only inventory of inbound FK paths and supporting indexes.
-- Run on production for diagnosis only; no DELETE, EXPLAIN ANALYZE or DDL.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
WITH RECURSIVE reachable(relid) AS (
  SELECT unnest(ARRAY['public.campaigns'::regclass::oid,
                      'public.campaign_batches'::regclass::oid])
  UNION
  SELECT c.conrelid FROM pg_constraint c JOIN reachable r ON c.confrelid=r.relid
  WHERE c.contype='f' AND c.confdeltype='c'
), fks AS (
  SELECT c.* FROM pg_constraint c JOIN reachable r ON c.confrelid=r.relid
  WHERE c.contype='f'
)
SELECT f.confrelid::regclass AS parent_table, f.conrelid::regclass AS child_table,
       f.conname, pg_get_constraintdef(f.oid) AS definition,
       s.n_live_tup AS estimated_rows,
       EXISTS (
         SELECT 1 FROM pg_index i JOIN pg_class ic ON ic.oid=i.indexrelid
         JOIN pg_am am ON am.oid=ic.relam
         WHERE i.indrelid=f.conrelid AND i.indisvalid AND i.indisready
           AND i.indpred IS NULL AND am.amname='btree'
           AND i.indnkeyatts >= cardinality(f.conkey)
           AND ARRAY(SELECT k FROM unnest(i.indkey) WITH ORDINALITY AS x(k,n)
                     WHERE n <= cardinality(f.conkey) ORDER BY k)
               = ARRAY(SELECT k FROM unnest(f.conkey) AS x(k) ORDER BY k)
       ) AS has_candidate_index
FROM fks f LEFT JOIN pg_stat_user_tables s ON s.relid=f.conrelid
ORDER BY has_candidate_index, estimated_rows DESC NULLS LAST, parent_table, child_table;

WITH RECURSIVE reachable(relid) AS (
  SELECT unnest(ARRAY['public.campaigns'::regclass::oid,
                      'public.campaign_batches'::regclass::oid])
  UNION
  SELECT c.conrelid FROM pg_constraint c JOIN reachable r ON c.confrelid=r.relid
  WHERE c.contype='f' AND c.confdeltype='c'
)
SELECT t.tgrelid::regclass AS relation, t.tgname, t.tgenabled,
       pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t JOIN reachable r ON r.relid=t.tgrelid
WHERE NOT t.tgisinternal AND (t.tgtype::integer & 8) <> 0
ORDER BY relation, t.tgname;
COMMIT;
