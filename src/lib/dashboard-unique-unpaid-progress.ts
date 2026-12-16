import { dbQuery } from "@/lib/db/pool";
import { getProgressSingleFlight } from "@/lib/dashboard-progress-singleflight";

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
 * 051-A.1: same statement snapshot; no cache or new index.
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

// Global indicator: start at the unique canonical row, not at every link.
// A semi-join preserves one row per target. Test batch membership against the
// small live batch set without probing the changing link heap once per batch.
const CHANGING_LINKS_PROGRESS_SQL = `
  with checked_run as materialized (
    select target_installment_ref_id
      from general_sync_run_installments where run_id = $1::uuid
  )
  select count(*)::int as total, count(checked.target_installment_ref_id)::int as processed
    from member_target_installments canonical
    left join checked_run checked on checked.target_installment_ref_id = canonical.id
   where canonical.payment_status = 'unpaid'
     and exists (
       select 1 from campaign_batch_members link
        where link.target_installment_ref_id = canonical.id and link.deleted_at is null
          and (link.batch_id in (
            select b.id from campaign_batches b join campaigns c on c.id = b.campaign_id
             where b.deleted_at is null and c.deleted_at is null
          )) is true
     )`;

// The covering index is inexpensive when VACUUM has marked all pages visible.
// During writes, looking up visibility in the heap per link can cost much more
// than scanning the table once. Catalog estimates only choose the access path.
// Both branches count live data in the same snapshot, with empty filter arrays.
export const DASHBOARD_GLOBAL_UNPAID_PROGRESS_SQL = `
  with link_stats as materialized (
    select relpages > 0 and relallvisible = relpages
       and current_setting('track_counts') = 'on'
       and pg_stat_get_dead_tuples(oid) = 0
       and pg_stat_get_ins_since_vacuum(oid) = 0
       and pg_stat_get_xact_tuples_inserted(oid) = 0
       and pg_stat_get_xact_tuples_updated(oid) = 0
       and pg_stat_get_xact_tuples_deleted(oid) = 0 as all_visible
      from pg_catalog.pg_class
     where oid = 'campaign_batch_members'::regclass
  )
  select * from (${DASHBOARD_UNIQUE_UNPAID_PROGRESS_SQL}) indexed_links
   where (select all_visible from link_stats)
  union all
  select * from (${CHANGING_LINKS_PROGRESS_SQL}) changing_links
   where not (select all_visible from link_stats)`;

export async function getDashboardUniqueUnpaidProgress(input: {
  runId: string;
  campaignIds: string[];
  batchIds: string[];
}): Promise<{ processed: number; total: number }> {
  return getProgressSingleFlight().run(input, async (scope) => {
    const filtered = scope.campaignIds.length > 0 || scope.batchIds.length > 0;
    const result = await dbQuery<{ processed: number; total: number }>(
      filtered ? DASHBOARD_UNIQUE_UNPAID_PROGRESS_SQL : DASHBOARD_GLOBAL_UNPAID_PROGRESS_SQL,
      [scope.runId, scope.campaignIds, scope.batchIds]
    );
    const counts = result.rows[0];
    if (result.rows.length !== 1 || !counts || !Number.isSafeInteger(counts.processed) || !Number.isSafeInteger(counts.total)
      || counts.processed < 0 || counts.processed > counts.total) {
      throw new Error("Contagem de parcelas pendentes ausente ou inconsistente na sincronização geral.");
    }
    return counts;
  });
}
