-- 053-A: version the seven production-validated FK indexes.
-- The migration runner wraps SQL in a transaction; CONCURRENTLY is not legal here.
-- Existing production indexes are reused only if their catalog definitions match.
SET LOCAL lock_timeout = '5s';
CREATE INDEX IF NOT EXISTS idx_processing_jobs_target_member_link_id ON public.processing_jobs USING btree (target_member_link_id);
CREATE INDEX IF NOT EXISTS idx_processing_jobs_campaign_id ON public.processing_jobs USING btree (campaign_id);
CREATE INDEX IF NOT EXISTS idx_general_sync_run_batches_batch_id ON public.general_sync_run_batches USING btree (batch_id);
CREATE INDEX IF NOT EXISTS idx_general_sync_run_batches_campaign_id ON public.general_sync_run_batches USING btree (campaign_id);
CREATE INDEX IF NOT EXISTS idx_general_sync_run_batches_waiting_job_id ON public.general_sync_run_batches USING btree (waiting_job_id);
CREATE INDEX IF NOT EXISTS idx_general_sync_run_batches_processing_job_id ON public.general_sync_run_batches USING btree (processing_job_id);
CREATE INDEX IF NOT EXISTS idx_general_sync_runs_current_batch_id ON public.general_sync_runs USING btree (current_batch_id);

DO $$
DECLARE
  expected record;
BEGIN
  FOR expected IN SELECT * FROM (VALUES
    ('idx_processing_jobs_target_member_link_id', 'processing_jobs', 'target_member_link_id'),
    ('idx_processing_jobs_campaign_id', 'processing_jobs', 'campaign_id'),
    ('idx_general_sync_run_batches_batch_id', 'general_sync_run_batches', 'batch_id'),
    ('idx_general_sync_run_batches_campaign_id', 'general_sync_run_batches', 'campaign_id'),
    ('idx_general_sync_run_batches_waiting_job_id', 'general_sync_run_batches', 'waiting_job_id'),
    ('idx_general_sync_run_batches_processing_job_id', 'general_sync_run_batches', 'processing_job_id'),
    ('idx_general_sync_runs_current_batch_id', 'general_sync_runs', 'current_batch_id')
  ) AS v(index_name, table_name, column_name)
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_index i
      JOIN pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_class tbl ON tbl.oid = i.indrelid
      JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
      JOIN pg_am am ON am.oid = idx.relam
      JOIN pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = i.indkey[0]
      WHERE ns.nspname = 'public'
        AND idx.relnamespace = ns.oid
        AND idx.relname = expected.index_name
        AND tbl.relname = expected.table_name
        AND a.attname = expected.column_name
        AND i.indisvalid AND i.indisready AND i.indislive
        AND NOT i.indisunique
        AND i.indnkeyatts = 1 AND i.indnatts = 1
        AND i.indpred IS NULL AND i.indexprs IS NULL
        AND am.amname = 'btree'
        AND i.indoption[0] = 0
        AND EXISTS (SELECT 1 FROM pg_opclass opc WHERE opc.oid = i.indclass[0] AND opc.opcdefault)
    ) THEN
      RAISE EXCEPTION '053-A: indice ausente, invalido ou divergente: %', expected.index_name;
    END IF;
  END LOOP;
END $$;
