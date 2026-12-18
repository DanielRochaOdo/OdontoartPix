import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { withSyncTestTransaction } from "./fixtures/sync-transaction";

const describeDb = process.env.CI === "true" ? describe.sequential : describe.skip;

describeDb("054 · propagação da parcela canônica entre lotes", () => {
  const campaign = randomUUID();
  const member = randomUUID();
  const batches = [randomUUID(), randomUUID(), randomUUID()];

  async function createLinks(db: PoolClient) {
    await db.query("insert into campaigns(id, name) values ($1, $2)", [campaign, "054-" + campaign]);
    await db.query("insert into members(id, cpf, cpf_hash) values ($1, $2, $3)", [member, member.slice(-11), member]);
    await db.query(
      `insert into campaign_batches(id, campaign_id, name)
       select id, $1, id::text from unnest($2::uuid[]) b(id)`, [campaign, batches]
    );
    const { rows } = await db.query<{ target_installment_ref_id: string }>(
      `insert into campaign_batch_members(campaign_id, batch_id, member_id, target_installment_id,
         installment_amount_cents, total_pending_amount_cents, payment_status, processing_status)
       select $1, id, $2, '54001', 10000, 10000, 'unpaid', 'completed' from unnest($3::uuid[]) b(id)
       returning target_installment_ref_id`, [campaign, member, batches]
    );
    const target = rows[0].target_installment_ref_id;
    expect(rows.map(row => row.target_installment_ref_id)).toEqual([target, target, target]);
    return target;
  }

  async function targetUpdates(db: PoolClient) {
    const { rows } = await db.query<{ updates: number }>(
      `select n_tup_upd::int as updates from pg_stat_xact_user_tables
       where relid = 'public.member_target_installments'::regclass`
    );
    return rows[0].updates;
  }

  it("grava a parcela uma vez e propaga pagamento parcial, saldo e horário aos três lotes", () => withSyncTestTransaction(async db => {
    const target = await createLinks(db);
    const before = await targetUpdates(db);
    await db.query(
      `update campaign_batch_members set payment_status = 'paid', payment_status_source = 'erp_explicit',
         payment_amount_cents = 4000, total_pending_amount_cents = 6000, last_erp_status_at = now()
       where batch_id = $1`, [batches[0]]
    );
    expect((await targetUpdates(db)) - before).toBe(1);
    const { rows } = await db.query(
      `select m.payment_status, m.payment_amount_cents::int as paid, m.total_pending_amount_cents::int as pending,
              m.last_erp_status_at = now() as checked, b.paid_records, b.total_pending_amount_cents::int as batch_pending
         from campaign_batch_members m join campaign_batches b on b.id = m.batch_id
        where m.target_installment_ref_id = $1`, [target]
    );
    expect(rows).toEqual(batches.map(() => ({
      payment_status: "paid", paid: 4000, pending: 6000, checked: true, paid_records: 1, batch_pending: 6000
    })));
  }));

  it("recupera o vencimento de um vínculo mesmo se o carimbo canônico já é o da transação", () => withSyncTestTransaction(async db => {
    const target = await createLinks(db);
    await db.query("update campaign_batch_members set due_date_text = '2026-12-20' where batch_id = $1", [batches[1]]);
    await db.query("update member_target_installments set due_date_text = null, updated_at = now() where id = $1", [target]);
    await db.query("update campaign_batch_members set last_erp_status_at = now() where batch_id = $1", [batches[0]]);
    const { rows } = await db.query("select due_date_text from member_target_installments where id = $1", [target]);
    expect(rows).toEqual([{ due_date_text: "2026-12-20" }]);
  }));

  it("mantém a vinculação por associado e código quando a parcela do lote muda", () => withSyncTestTransaction(async db => {
    const target = await createLinks(db);
    const { rows } = await db.query(
      `update campaign_batch_members set target_installment_id = ' 54002 ' where batch_id = $1
       returning target_installment_ref_id, target_installment_id`, [batches[1]]
    );
    expect(rows[0].target_installment_id).toBe("54002");
    expect(rows[0].target_installment_ref_id).not.toBe(target);
    const { rows: targets } = await db.query(
      "select id from member_target_installments where member_id = $1 and external_installment_code = '54002'", [member]
    );
    expect(targets).toEqual([{ id: rows[0].target_installment_ref_id }]);
  }));

  it("mantém o índice de fila válido e elimina apenas os três índices substituídos", () => withSyncTestTransaction(async db => {
    const { rows } = await db.query(
      `select indexrelid::regclass::text as name, indisvalid, indisready
         from pg_index
        where indrelid = 'public.campaign_batch_members'::regclass
          and indexrelid::regclass::text = any($1::text[])`,
      [[
        "campaign_batch_members_retry_queue_idx",
        "campaign_batch_members_claimable_idx",
        "campaign_batch_members_next_check_idx",
        "campaign_batch_members_local_claim_idx"
      ]]
    );
    expect(rows).toEqual([{ name: "campaign_batch_members_retry_queue_idx", indisvalid: true, indisready: true }]);
  }));
});
