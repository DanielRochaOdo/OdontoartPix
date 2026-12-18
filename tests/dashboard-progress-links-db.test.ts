import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getDbPool } from "@/lib/db/pool";

const describeDb = process.env.CI === "true" ? describe.sequential : describe.skip;

describeDb("053 · vínculos do progresso global no PostgreSQL", () => {
  const campaign = randomUUID();
  const member = randomUUID();
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  const [first, second] = [randomUUID(), randomUUID()];
  let db: PoolClient;
  let target: string;

  beforeAll(async () => {
    db = await getDbPool().connect();
  });

  afterAll(async () => {
    db.release();
    await getDbPool().end();
  });

  beforeEach(async () => {
    await db.query("begin");
    await db.query("insert into campaigns(id, name) values ($1, $2)", [campaign, "053-" + campaign]);
    await db.query("insert into members(id, cpf, cpf_hash) values ($1, $2, $3)", [member, member.slice(-11), member]);
    await db.query(
      `insert into campaign_batches(id, campaign_id, name)
       values ($1, $4, 'A'), ($2, $4, 'B'), ($3, $4, 'C')`, [a, b, c, campaign]
    );
    const { rows } = await db.query<{ target_installment_ref_id: string }>(
      `insert into campaign_batch_members(id, campaign_id, batch_id, member_id, target_installment_id)
       values ($1, $3, $4, $6, '53001'), ($2, $3, $5, $6, '53001')
       returning target_installment_ref_id`, [first, second, campaign, a, b, member]
    );
    target = rows[0].target_installment_ref_id;
    expect(rows[1].target_installment_ref_id).toBe(target);
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  // Array order is immaterial. Comparing sorted arrays also detects repeated batches.
  async function checkLinks(id: string, ...batches: string[]) {
    const { rows } = await db.query<{ batch_ids: string[]; tuple: string }>(
      `select batch_ids, ctid::text as tuple from public.dashboard_progress_links
        where target_installment_ref_id = $1`, [id]
    );
    expect(rows.map(row => row.batch_ids.sort())).toEqual(batches.length ? [batches.sort()] : []);
    return rows[0]?.tuple;
  }

  it("remove e reativa vínculos compartilhados e exclui a linha após a última remoção", async () => {
    await checkLinks(target, a, b);
    await db.query("update campaign_batch_members set deleted_at = now() where id = $1", [first]);
    await checkLinks(target, b);
    await db.query("update campaign_batch_members set deleted_at = null where id = $1", [first]);
    await checkLinks(target, a, b);
    await db.query("delete from campaign_batch_members where id = $1", [second]);
    await checkLinks(target, a);
    await db.query("delete from campaign_batch_members where id = $1", [first]);
    await checkLinks(target);
  });

  it("acompanha uma mudança de lote e a troca de parcela feita pelo trigger BEFORE", async () => {
    await db.query("update campaign_batch_members set batch_id = $1 where id = $2", [c, first]);
    await checkLinks(target, b, c);
    const { rows } = await db.query<{ target_installment_ref_id: string }>(
      `update campaign_batch_members set target_installment_id = '53002' where id = $1
       returning target_installment_ref_id`, [first]
    );
    const replacement = rows[0].target_installment_ref_id;
    expect(replacement).not.toBe(target);
    await checkLinks(target, b);
    await checkLinks(replacement, c);
  });

  it("preserva a mesma versão física da linha durante o processamento e a exclusão lógica de lote ou campanha", async () => {
    const before = await checkLinks(target, a, b);
    await db.query("update campaign_batch_members set processing_status = 'processing' where id = $1", [first]);
    await db.query("update campaign_batches set deleted_at = now() where id = $1", [a]);
    await db.query("update campaigns set deleted_at = now() where id = $1", [campaign]);
    expect(await checkLinks(target, a, b)).toBe(before);
  });

  it("desfaz a remoção de um vínculo e a limpeza por TRUNCATE na mesma transação", async () => {
    await db.query("savepoint original");
    await db.query("delete from campaign_batch_members where id = $1", [first]);
    await checkLinks(target, b);
    await db.query("truncate table public.campaign_batch_members cascade");
    await checkLinks(target);
    await db.query("rollback to savepoint original");
    await checkLinks(target, a, b);
  });

  it.each(["ausente", "duplicado"])("interrompe a mudança de lote se detectar um vínculo %s", async fault => {
    await db.query("savepoint original");
    const missing = fault === "ausente";
    await db.query(
      "update public.dashboard_progress_links set batch_ids = $1::uuid[] where target_installment_ref_id = $2",
      [missing ? [b] : [a, b, c], target]
    );
    await expect(db.query("update campaign_batch_members set batch_id = $1 where id = $2", [c, first]))
      .rejects.toMatchObject({
        code: "23514",
        message: expect.stringContaining(`053: vinculo ${fault} no progresso, parcela ${target}, lote ${missing ? a : c}`)
      });
    await db.query("rollback to savepoint original");
    await checkLinks(target, a, b);
    expect((await db.query("select batch_id from campaign_batch_members where id = $1", [first])).rows)
      .toEqual([{ batch_id: a }]);
  });
});
