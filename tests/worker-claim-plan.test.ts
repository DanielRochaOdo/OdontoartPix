import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  preferOrderedClaim, restoreClaimSettings, shouldPreferOrderedClaim
} from "@/lib/worker-claim-plan";
import { withSyncTestTransaction } from "./fixtures/sync-transaction";

const job = {
  general_sync_run_id: "run", processing_origin: "dashboard", processing_scope: "dashboard",
  target_member_link_id: null, filtered_error_request_id: null, primary_claim_index_ready: true
};

it("restringe o plano ordenado à fila principal da sincronização geral com índice disponível", () => {
  for (const limit of [2, 8, 20, 80]) {
    expect(shouldPreferOrderedClaim(job, "primary", limit)).toBe(true);
  }
  expect(shouldPreferOrderedClaim(job, "primary", 1)).toBe(false);
  expect(shouldPreferOrderedClaim(job, "retry", 80)).toBe(false);
  expect(shouldPreferOrderedClaim(job, "all", 80)).toBe(false);
  for (const patch of [
    { primary_claim_index_ready: false }, { general_sync_run_id: null },
    { processing_origin: "manual" }, { processing_scope: "batch" },
    { target_member_link_id: "link" }, { filtered_error_request_id: "replay" }
  ]) {
    expect(shouldPreferOrderedClaim({ ...job, ...patch }, "primary", 20)).toBe(false);
  }
});

const databaseTest = it.runIf(process.env.CI === "true");

databaseTest("restaura os parâmetros antes da escrita e ao sair da transação sem itens ou com erro", () =>
  withSyncTestTransaction(async client => {
    const read = async () => (await client.query(
      "select current_setting('enable_sort') as enable_sort, current_setting('jit') as jit"
    )).rows[0];
    const original = await read();
    for (const enable_sort of ["on", "off"]) {
      for (const jit of ["on", "off"]) {
        await client.query("select set_config('enable_sort', $1, true), set_config('jit', $2, true)", [enable_sort, jit]);
        const prior = await preferOrderedClaim(client);
        expect(await read()).toEqual({ enable_sort: "off", jit: "off" });
        await restoreClaimSettings(client, prior);
        expect(await read()).toEqual({ enable_sort, jit });
      }
    }
    await client.query("rollback");
    for (const end of ["commit", "rollback"]) {
      await client.query("begin");
      await preferOrderedClaim(client);
      if (end === "rollback") await expect(client.query("select 1/0")).rejects.toMatchObject({ code: "22012" });
      await client.query(end);
      expect(await read()).toEqual(original);
    }
  }));

databaseTest("a reserva respeita o cancelamento da execução antes da parada do job", () =>
  withSyncTestTransaction(async client => {
    const worker = readFileSync("src/lib/local-processing-worker.ts", "utf8");
    const guard = worker.match(/const activeJob = await clientQuery<\{ id: string \}>\(client,\s*\x60([\s\S]*?)\x60,/)?.[1];
    if (!guard) throw new Error("Consulta de autorização da reserva ausente");
    await client.query("set local search_path = pg_temp, pg_catalog");
    await client.query(`
      create temp table general_sync_runs (id integer primary key, status text);
      create temp table processing_jobs (
        id integer primary key, status text, locked_by text, stop_requested_at timestamptz, general_sync_run_id integer
      );
      insert into general_sync_runs values (1, 'running'), (2, 'cancelling'), (3, 'cancelled');
      insert into processing_jobs values
        (1,'running','a',null,1), (2,'running','a',null,2), (3,'running','a',null,3),
        (4,'running','a',null,null), (5,'running','a',now(),1), (6,'queued','a',null,1);
    `);
    for (const id of [1, 2, 3, 4, 5, 6]) {
      expect((await client.query(guard, [id, "a"])).rowCount).toBe([1, 4].includes(id) ? 1 : 0);
    }
    expect((await client.query(guard, [1, "b"])).rowCount).toBe(0);
    await client.query("update general_sync_runs set status='cancelling' where id=1");
    expect((await client.query(guard, [1, "a"])).rowCount).toBe(0);
  }));
