import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { expect, it, vi } from "vitest";
import { getGeneralSyncRun, RUN_ACTIVITIES_SQL } from "@/lib/general-sync-read";
import { withSyncTestTransaction } from "./fixtures/sync-transaction";

const query = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/pool", () => ({ dbQuery: query }));

// Match the compatibility view's projected fields and the former label conversion.
// Equal timestamps previously had no tie-breaker. Compare both readers by ID then.
const referenceSql = `
  select id, event_type, campaign_name, batch_name, reason,
         coalesce((details->>'processedCount')::int, 0) as processed_count, created_at
    from event_logs
   where category = 'processing' and details->>'runId' = $1
   order by created_at desc, id desc
   limit 12`;

it("busca as atividades por UUID sem reconstruir os eventos de todas as sincronizações", () => {
  expect(RUN_ACTIVITIES_SQL).not.toMatch(/\bevent_logs\b|jsonb_build_object/i);
  expect(RUN_ACTIVITIES_SQL).toContain("r.id = $1::uuid");
  expect(RUN_ACTIVITIES_SQL).toContain("b.run_id = $1::uuid");
});

it.runIf(process.env.CI === "true")("preserva os eventos da 012, os rótulos públicos e as 12 atividades mais recentes",
  () => withSyncTestTransaction(verifyActivities), 30_000);

async function verifyActivities(client: PoolClient) {
  const run = randomUUID();
  const campaign = randomUUID();
  const checkEvents = async () => {
    const legacy = await client.query(referenceSql, [run]);
    const current = await client.query(RUN_ACTIVITIES_SQL, [run]);
    expect(current.rows).toEqual(legacy.rows);
    const { activities } = await getGeneralSyncRun(run);
    expect(activities.map(({ label, ...event }) => event)).toEqual(legacy.rows.map(row => ({
      id: row.id, type: row.event_type, campaignName: row.campaign_name,
      batchName: row.batch_name, createdAt: row.created_at.toISOString()
    })));
    return activities;
  };

  try {
    query.mockImplementation((sql, params) => client.query(sql, params));
    expect((await client.query(RUN_ACTIVITIES_SQL, [run])).rows).toEqual([]);
    await client.query("insert into campaigns(id, name) values ($1, 'Campanha de teste')", [campaign]);
    await client.query(`
      insert into campaign_batches(campaign_id, name)
      select $1, 'Lote ' || n from generate_series(1,15) n`, [campaign]);
    await client.query(`
      insert into general_sync_runs(id, status, current_batch_name, processed_count, created_at, updated_at)
      values ($1, 'queued', 'Lote 1', 1234, '2026-01-01 01:00+00', '2026-01-01 04:00+00'),
             (gen_random_uuid(), 'completed', 'Outra execução', 567, now(), now())`, [run]);
    await client.query(`
      insert into general_sync_run_batches
        (run_id, campaign_id, campaign_name, batch_id, batch_name, position, status, processed_count, message, updated_at)
      select $1, campaign_id, 'Campanha de teste', id, name, 1, 'pending', 1234, 'Lote interrompido', '2026-01-01 03:00+00'
        from campaign_batches where campaign_id = $2 and name = 'Lote 1'`, [run, campaign]);

    for (const [state, batch, finishLabel] of [
      ["queued", "pending", null],
      ["running", "queued", null],
      ["paused", "waiting_active_job", null],
      ["cancelling", "running", null],
      ["completed", "completed", "Processamento geral concluido"],
      ["completed_with_errors", "completed_with_errors", "Processamento geral concluido com erros"],
      ["failed", "failed", "Interrompida"],
      ["cancelled", "cancelled", "Sincronizacao geral cancelada definitivamente"]
    ] as const) {
      await client.query(`
        update general_sync_runs set status = $2, failure_reason = 'Interrompida',
               cancel_reason = case when $2 = 'cancelled' then 'Cancelada' end,
               finished_at = case when $2 = 'completed' then '2026-01-01 05:00+00'::timestamptz end
         where id = $1`, [run, state]);
      await client.query(`
        update general_sync_run_batches set status = $2,
               started_at = case when $2 in ('waiting_active_job','running','completed','failed')
                                 then '2026-01-01 02:00+00'::timestamptz end,
               finished_at = case when $2 = 'completed' then '2026-01-01 03:30+00'::timestamptz end,
               processed_count = case when $2 = 'cancelled' then 0 else 1234 end
         where run_id = $1`, [run, batch]);
      const events = await checkEvents();
      const labels = events.map(event => event.label);
      expect(labels).toContain("Atividade de processamento registrada");
      if (batch !== "pending") expect(labels).toContain("Lote colocado em processamento");
      if (finishLabel) {
        expect(labels[0]).toBe(finishLabel);
        expect(labels).toContain(batch === "failed" ? "Lote interrompido"
          : batch === "cancelled" ? "Lote concluido" : "Lote concluido: 1.234 registros");
      }
    }

    // Fourteen batches share both timestamps, including the cutoff at row 12.
    await client.query(`
      insert into general_sync_run_batches(run_id, campaign_id, batch_id, batch_name, position, status, updated_at)
      select $1, campaign_id, id, name, substring(name from 6)::int, 'completed', '2026-01-02 01:00+00'
        from campaign_batches where campaign_id = $2 and name <> 'Lote 1'`, [run, campaign]);
    const newest = await checkEvents();
    expect(newest).toHaveLength(12);
    expect(newest.map(event => event.id)).toEqual(newest.map(event => event.id).sort().reverse());
  } finally {
    query.mockReset();
  }
}
