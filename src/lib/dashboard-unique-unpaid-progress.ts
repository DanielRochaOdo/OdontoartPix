import { dbQuery } from "@/lib/db/pool";
import { withTransaction } from "@/lib/db/transaction";
import { getProgressSingleFlight, type ProgressScope, type UniqueUnpaidProgress } from "@/lib/dashboard-progress-singleflight";

/**
 * Dashboard-only counter. Resolve the selected campaign/batch scope first,
 * then de-duplicate by canonical installment ID. A target shared with an
 * unselected batch is still present when ANY selected batch contains it.
 *
 * The numerator is the number of currently unpaid canonical installments
 * successfully checked by this general-sync run. The per-run registry also
 * credits a consultation made through another batch in the same run.
 * Materialize only the current run's registry and join it as a set. Its
 * primary key (run_id, target_installment_ref_id) guarantees one match per target.
 * The filtered query resolves the selected scope directly from the links.
 */
export const DASHBOARD_UNIQUE_UNPAID_PROGRESS_SQL = `with selected_targets as materialized (
       select distinct cbm.target_installment_ref_id as target_id
         from campaign_batch_members cbm
         join campaign_batches cb on cb.id = cbm.batch_id
         join campaigns c on c.id = cb.campaign_id
        where cbm.deleted_at is null
          and cb.deleted_at is null
          and c.deleted_at is null
          and cbm.target_installment_ref_id is not null
          and (cardinality($2::uuid[]) = 0 or c.id = any($2::uuid[]))
          and (cardinality($3::uuid[]) = 0 or cb.id = any($3::uuid[]))
     ), unpaid_targets as (
       select canonical.id
         from selected_targets selected
         join member_target_installments canonical on canonical.id = selected.target_id
        where canonical.payment_status = 'unpaid'
     ), checked_run as materialized (select target_installment_ref_id from general_sync_run_installments where run_id=$1::uuid) select count(*)::int as total,count(checked.target_installment_ref_id)::int as processed from unpaid_targets u left join checked_run checked on checked.target_installment_ref_id=u.id`;

// One row per canonical ID. Test the first batch with a hashed membership
// check. If it is inactive, any other live batch still qualifies the target.
// All financial and run state is evaluated in this same statement snapshot.
export const DASHBOARD_GLOBAL_UNPAID_PROGRESS_SQL = `
  with live_batches as materialized (
    select b.id from campaign_batches b join campaigns c on c.id = b.campaign_id
     where b.deleted_at is null and c.deleted_at is null
  ), checked_run as materialized (
    select target_installment_ref_id
      from general_sync_run_installments where run_id = $1::uuid
  )
  select count(*)::int as total, count(checked.target_installment_ref_id)::int as processed
    from member_target_installments canonical
    join dashboard_progress_links links on links.target_installment_ref_id = canonical.id
    left join checked_run checked on checked.target_installment_ref_id = canonical.id
   where canonical.payment_status = 'unpaid'
     and (links.batch_ids[1] in (select id from live_batches)
          or links.batch_ids && array(select id from live_batches)) is true`;

export async function getDashboardUniqueUnpaidProgress(input: ProgressScope): Promise<UniqueUnpaidProgress> {
  return getProgressSingleFlight().run(input, async (scope) => {
    const filtered = scope.campaignIds.length > 0 || scope.batchIds.length > 0;
    const result = filtered
      ? await dbQuery<UniqueUnpaidProgress>(DASHBOARD_UNIQUE_UNPAID_PROGRESS_SQL, [scope.runId, scope.campaignIds, scope.batchIds])
      : await withTransaction(async (client) => {
          // Limit JIT changes to this read, including when it fails.
          await client.query("SET LOCAL jit = off");
          return client.query<UniqueUnpaidProgress>(DASHBOARD_GLOBAL_UNPAID_PROGRESS_SQL, [scope.runId]);
        }, { readOnly: true });
    const counts = result.rows[0];
    if (result.rows.length !== 1 || !counts || !Number.isSafeInteger(counts.processed) || !Number.isSafeInteger(counts.total)
      || counts.processed < 0 || counts.processed > counts.total) {
      throw new Error("Contagem de parcelas pendentes ausente ou inconsistente na sincronização geral.");
    }
    return counts;
  });
}
