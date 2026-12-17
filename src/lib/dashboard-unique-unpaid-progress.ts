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

const LIVE_BATCH_SQL = `link.batch_id in (
  select b.id from campaign_batches b join campaigns c on c.id = b.campaign_id
   where b.deleted_at is null and c.deleted_at is null
)`;

// Both predicates accept exactly the same live links. During heavy writes,
// keep the whole eligibility test under IS TRUE. A separate deleted_at IS NULL
// would let PostgreSQL use the partial index even when its visibility estimate
// is stale, requiring a heap lookup for almost every entry.
function changingLinksProgressSQL(mode: "adaptive" | "scan") {
  const eligible = mode === "scan"
    ? `(link.deleted_at is null and ${LIVE_BATCH_SQL}) is true`
    : `link.deleted_at is null and (${LIVE_BATCH_SQL}) is true`;
  return `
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
        where link.target_installment_ref_id = canonical.id and ${eligible}
     )`;
}

// VACUUM without ANALYZE can restore visibility while the change count stays
// high. In that case, compare the table blocks touched per index entry with
// the cost of a full pass. Probe by canonical UUID to avoid favoring one batch.
const INDEX_PROBE_SQL = `
  select (pg_stat_get_xact_blocks_fetched(links.oid) - links.initial_blocks) * links.reltuples::float8
         < count(*) * links.relpages
    from (
      select 1 from campaign_batch_members probe
       where probe.deleted_at is null and probe.target_installment_ref_id is not null
       order by probe.target_installment_ref_id
       limit 128
    ) sample`;

// Check write volume first. A heap read can prune old row versions, leaving
// zero dead tuples while relallvisible still reflects the previous VACUUM.
// Statistics only select a plan. All counts come from the same live snapshot.
export const DASHBOARD_GLOBAL_UNPAID_PROGRESS_SQL = `
  with link_stats as materialized (
    select case
      when relpages <= 0 or reltuples <= 0 or current_setting('track_counts') <> 'on' then 'scan'
      when (pg_stat_get_mod_since_analyze(oid) + local_changes)
           * (reltuples::float8 / relpages) >= relpages then
        case when looks_visible and local_changes = 0
              and greatest(pg_stat_get_last_vacuum_time(oid), pg_stat_get_last_autovacuum_time(oid))
                > greatest(pg_stat_get_last_analyze_time(oid), pg_stat_get_last_autoanalyze_time(oid))
              and (${INDEX_PROBE_SQL})
             then 'indexed' else 'scan' end
      when looks_visible and local_changes = 0 then 'indexed'
      else 'adaptive'
    end as mode
    from (
      select oid, relpages, reltuples,
             relallvisible = relpages and pg_stat_get_dead_tuples(oid) = 0
               and pg_stat_get_ins_since_vacuum(oid) = 0 as looks_visible,
             pg_stat_get_xact_blocks_fetched(oid) as initial_blocks,
             pg_stat_get_xact_tuples_inserted(oid) + pg_stat_get_xact_tuples_updated(oid)
             + pg_stat_get_xact_tuples_deleted(oid) as local_changes
        from pg_catalog.pg_class where oid = 'campaign_batch_members'::regclass
    ) links
  )
  select * from (${DASHBOARD_UNIQUE_UNPAID_PROGRESS_SQL}) indexed_links
   where (select mode from link_stats) = 'indexed'
  union all
  select * from (${changingLinksProgressSQL("adaptive")}) adaptive_links
   where (select mode from link_stats) = 'adaptive'
  union all
  select * from (${changingLinksProgressSQL("scan")}) changing_links
   where (select mode from link_stats) = 'scan'`;

export async function getDashboardUniqueUnpaidProgress(input: ProgressScope): Promise<UniqueUnpaidProgress> {
  return getProgressSingleFlight().run(input, async (scope) => {
    const filtered = scope.campaignIds.length > 0 || scope.batchIds.length > 0;
    const params = [scope.runId, scope.campaignIds, scope.batchIds];
    const result = filtered
      ? await dbQuery<UniqueUnpaidProgress>(DASHBOARD_UNIQUE_UNPAID_PROGRESS_SQL, params)
      : await withTransaction(async (client) => {
          // Planning all three branches can trigger JIT even though only one runs.
          // Set it before planning and restore the session on commit or rollback.
          await client.query("SET LOCAL jit = off");
          return client.query<UniqueUnpaidProgress>(DASHBOARD_GLOBAL_UNPAID_PROGRESS_SQL, params);
        }, { readOnly: true });
    const counts = result.rows[0];
    if (result.rows.length !== 1 || !counts || !Number.isSafeInteger(counts.processed) || !Number.isSafeInteger(counts.total)
      || counts.processed < 0 || counts.processed > counts.total) {
      throw new Error("Contagem de parcelas pendentes ausente ou inconsistente na sincronização geral.");
    }
    return counts;
  });
}
