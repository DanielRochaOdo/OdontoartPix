import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { withSyncTestTransaction } from "./fixtures/sync-transaction";

const worker = readFileSync("src/lib/local-processing-worker.ts", "utf8");
const sql = worker.match(/const queue = await clientQuery<\{[\s\S]*?\}>\(\s*client,\s*\x60([\s\S]*?)\x60,/)?.[1];
if (!sql) throw new Error("Consulta de encerramento da fila não encontrada");

it("aplica os filtros de parcela e de reprocessamento uma única vez para os três totais", () => {
  expect(sql.match(/from campaign_batch_members\b/gi)).toHaveLength(1);
  expect(sql.match(/from member_target_installments\b/gi)).toHaveLength(1);
  expect(sql.match(/from filtered_error_reprocess_items\b/gi)).toHaveLength(1);
});

it.runIf(process.env.CI === "true")("mantém a fila exata por lote, vínculo e pedido de reprocessamento", () =>
  withSyncTestTransaction(async (client) => {
    await client.query("set local time zone 'UTC'");
    await client.query("set local search_path = pg_temp, pg_catalog");
    await client.query(`
      create temp table member_target_installments as
      select lpad(n::text,32,'0')::uuid as id, status as payment_status from (values
        (10, 'paid'), (11, 'agreed'), (12, 'excluded'), (13, null), (14, 'unpaid')
      ) as targets(n, status)
    `);
    await client.query(`
      create temp table campaign_batch_members as
      select lpad(n::text,32,'0')::uuid as id, lpad('91',32,'0')::uuid as batch_id,
             case when n <> 1 then lpad(n::text,32,'0')::uuid end as target_installment_ref_id,
             case n when 1 then null when 15 then 'paid' when 16 then 'agreed' when 17 then 'excluded' else 'unpaid' end as payment_status,
             status as processing_status, attempts as processing_attempts, 3 as max_attempts,
             case when n=18 then now()+interval '1 day' end as next_check_at,
             retry_at::timestamptz as next_retry_at,
             case when n=6 then now() end as error_reprocess_requested_at,
             case when n=19 then now() end as deleted_at
        from (values
          (1,'pending',0,null), (2,'queued',0,null), (3,'aguardando',0,null),
          (4,'processing',3,null), (5,'retrying',3,'2020-01-01'), (6,'error',0,null),
          (7,'error',0,null), (8,'retrying',0,'2099-01-01'), (9,'pending',3,null),
          (10,'retrying',0,'2019-01-01'), (11,'processing',0,null), (12,'pending',0,null),
          (13,'retrying',0,null), (14,'processing',0,null), (15,'pending',0,null),
          (16,'processing',0,null), (17,'retrying',0,'2018-01-01'),
          (18,'queued',0,null), (19,'processing',0,null), (20,'completed',0,'2017-01-01')
        ) as links(n, status, attempts, retry_at)
    `);
    await client.query(`
      create temp table filtered_error_reprocess_items as
      select lpad('92',32,'0')::uuid as request_id, lpad(n::text,32,'0')::uuid as member_link_id, status
        from (values (1,'queued'),(4,'processing'),(5,'completed'),(8,'queued')) as items(n,status)
    `);

    const id = (n: number) => String(n).padStart(32, "0");
    const check = async (includeErrors: boolean, link: number | null, replay: number | null) => {
      const result = await client.query(sql, [id(91), includeErrors, link && id(link), replay && id(replay)]);
      return result.rows[0];
    };
    const full = { immediate_count: 4, processing_count: 2, next_retry_at: "2020-01-01 00:00:00+00" };
    const empty = { immediate_count: 0, processing_count: 0, next_retry_at: null };
    expect(await check(false, null, null)).toEqual(full);
    expect(await check(true, null, null)).toEqual({ ...full, immediate_count: 5 });
    expect(await check(true, null, 92)).toEqual({
      immediate_count: 1, processing_count: 1, next_retry_at: "2099-01-01 00:00:00+00"
    });
    expect(await check(false, 5, null)).toEqual({ ...empty, next_retry_at: full.next_retry_at });
    expect(await check(false, 5, 92)).toEqual(empty);
    expect(await check(true, null, 93)).toEqual(empty);
  })
);
