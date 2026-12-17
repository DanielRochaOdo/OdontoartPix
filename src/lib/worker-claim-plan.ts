import type { PoolClient } from "pg";
import { clientQuery } from "@/lib/db/transaction";
import { isGeneralSyncDashboardJob, type ProcessingJobScope } from "@/lib/processing-grouped-persistence";

type ClaimSettings = { enable_sort: string; jit: string };
export type ClaimPhase = "all" | "primary" | "retry";

export function shouldPreferOrderedClaim(
  job: ProcessingJobScope & { primary_claim_index_ready: boolean },
  phase: ClaimPhase,
  limit: number
): boolean {
  return phase === "primary" && limit > 1 &&
    job.primary_claim_index_ready && isGeneralSyncDashboardJob(job);
}

// Only inside the claim transaction. A sparse queue can make PostgreSQL sort
// the entire batch before LIMIT. Prefer the ordered index and avoid JIT if
// the planner still needs a sort with an artificially high cost.
export async function preferOrderedClaim(client: PoolClient): Promise<ClaimSettings> {
  const result = await clientQuery<ClaimSettings>(client,
    `with prior as materialized (
       select current_setting('enable_sort') as enable_sort, current_setting('jit') as jit
     )
     select prior.*, set_config('enable_sort', 'off', true) as local_sort,
            set_config('jit', 'off', true) as local_jit
       from prior`
  );
  const prior = result.rows[0];
  if (!prior) throw new Error("WORKER_CLAIM_SETTINGS_MISSING");
  return prior;
}

// Restore the actual session values before UPDATE and its triggers. An early
// return or exception ends the transaction and clears both local settings.
export async function restoreClaimSettings(client: PoolClient, prior: ClaimSettings) {
  await clientQuery(client,
    "select set_config('enable_sort', $1, true), set_config('jit', $2, true)",
    [prior.enable_sort, prior.jit]
  );
}
