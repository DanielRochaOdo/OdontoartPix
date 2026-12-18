import type { PoolClient } from "pg";
import { recalculateBatch } from "@/lib/batch-totals";
import { clientQuery } from "@/lib/db/transaction";

/**
 * Per-run registry: success is recorded only after the ERP result was
 * persisted, in the same transaction. Technical failures never enter it.
 * The canonical target UUID, not an installment code, is the identity.
 */
export function generalSyncUniqueTargetsEnabled() {
  return process.env.GENERAL_SYNC_UNIQUE_TARGETS_ENABLED === "true";
}

/** Record exactly the links eligible before any batch promotes a payment. */
export async function snapshotEligibleGeneralSyncLinks(
  client: PoolClient,
  input: { runId: string; scheduled: boolean }
): Promise<void> {
  await clientQuery(
    client,
    `insert into general_sync_run_eligible_links (
         run_id, member_link_id, batch_id, target_installment_ref_id
       )
       select $1::uuid, cbm.id, cbm.batch_id, cbm.target_installment_ref_id
         from general_sync_run_batches rb
         join campaign_batch_members cbm on cbm.batch_id = rb.batch_id
        where rb.run_id = $1::uuid
          and cbm.deleted_at is null
          and (cbm.payment_status is null or cbm.payment_status not in ('paid', 'agreed', 'excluded'))
          and (not $2::boolean or cbm.processing_status <> 'processing')
       on conflict (run_id, member_link_id) do nothing`,
    [input.runId, input.scheduled]
  );
}

export async function recordSuccessfulGeneralSyncTarget(
  client: PoolClient,
  input: { runId: string | null; jobId: string; batchId: string; memberLinkId: string }
): Promise<void> {
  if (!input.runId) return;

  await clientQuery(
    client,
    `insert into general_sync_run_installments (
         run_id, target_installment_ref_id, source_batch_id, source_job_id, checked_at
       )
       select pj.general_sync_run_id, cbm.target_installment_ref_id, cbm.batch_id, pj.id, now()
         from processing_jobs pj
         join campaign_batch_members cbm on cbm.id = $4::uuid
        where pj.id = $2::uuid
          and pj.general_sync_run_id = $1::uuid
          and cbm.batch_id = $3::uuid
          and cbm.target_installment_ref_id is not null
          and cbm.processing_status = 'completed'
       on conflict (run_id, target_installment_ref_id) do nothing`,
    [input.runId, input.jobId, input.batchId, input.memberLinkId]
  );
}

/** The original run scope is authoritative even after financial promotion. */
export function checkedGeneralSyncLinks(runParameter: number, batchParameter: number) {
  return `select eligible.member_link_id, eligible.target_installment_ref_id, checked.source_batch_id, checked.checked_at
            from general_sync_run_eligible_links eligible
            join general_sync_run_installments checked
              on checked.run_id = eligible.run_id
             and checked.target_installment_ref_id = eligible.target_installment_ref_id
           where eligible.run_id = $${runParameter}::uuid
             and eligible.batch_id = $${batchParameter}::uuid`;
}

/**
 * Financial values are already distributed by canonical triggers.
 * Marks operational links as served and refreshes their batch summary in
 * the caller's transaction, including when reuse leaves no job to enqueue.
 * Same-batch past successes are skipped without double counting.
 */
export async function reuseSuccessfulGeneralSyncTargets(
  client: PoolClient,
  input: { runId: string | null; batchId: string }
): Promise<number> {
  if (!input.runId) return 0;

  // Prevent legacy BEFORE triggers from interpreting an old lot snapshot
  // as a new financial result. Do not write any financial fields.
  const previousSync = await clientQuery<{ value: string | null }>(
    client, "select current_setting('odontoart.canonical_sync', true) as value"
  );
  await clientQuery(client, "select set_config('odontoart.canonical_sync', 'on', true)");
  // Resolve successful targets once, before touching the live batch. Joining
  // all three tables directly can probe the run registry once per batch link.
  const updated = await clientQuery<{ updated_count: number; reused_count: number }>(
    client,
    `with checked as materialized (
       ${checkedGeneralSyncLinks(1, 2)}
     ), served as (
       update campaign_batch_members cbm
          set processing_status = 'completed',
              processing_attempts = 0,
              stale_reclaim_count = 0,
              last_checked_at = greatest(cbm.last_checked_at, checked.checked_at),
              next_check_at = case
                when cbm.payment_status = 'unpaid' then now() + interval '55 minutes'
                else null end,
              next_retry_at = null,
              error_reprocess_requested_at = null,
              processing_error_code = null,
              last_error = null,
              updated_at = now()
         from checked
        where cbm.batch_id = $2::uuid
          and cbm.id = checked.member_link_id
          and cbm.target_installment_ref_id = checked.target_installment_ref_id
          and cbm.deleted_at is null
          and cbm.processing_status <> 'processing'
       returning checked.source_batch_id <> cbm.batch_id as from_other_batch
     )
     select count(*)::int as updated_count,
            count(*) filter (where from_other_batch)::int as reused_count
       from served`,
    [input.runId, input.batchId]
  );
  await clientQuery(client, "select set_config('odontoart.canonical_sync', $1, true)",
    [previousSync.rows[0]?.value ?? "off"]);

  // Same-batch recovery has reused_count = 0 but can still change links.
  // Recalculate once per affected batch, never once per reused installment.
  const counts = updated.rows[0]!;
  if (counts.updated_count > 0) await recalculateBatch(input.batchId, client);
  return counts.reused_count;
}
