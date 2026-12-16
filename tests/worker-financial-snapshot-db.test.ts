import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { SYNC_INSTALLMENTS_SQL, SYNC_PLAN_TOTALS_SQL } from "@/lib/worker-financial-snapshot";
import { withSyncTestTransaction } from "./fixtures/sync-transaction";

it.runIf(process.env.CI === "true")("reconcilia histórico e planos, preservando os gatilhos da parcela-alvo e a transação", () =>
  withSyncTestTransaction(async client => {
    const tag = randomUUID();
    const { rows: [link] } = await client.query(`
      with campaign as (insert into campaigns(name) values($1) returning id),
      batch as (insert into campaign_batches(name,campaign_id) select $1,id from campaign returning *),
      member as (insert into members(cpf,cpf_hash,external_user_code) values('12345678901',$1,$1) returning id)
      insert into campaign_batch_members(campaign_id,batch_id,member_id,target_installment_id)
      select b.campaign_id,b.id,m.id,'P1' from batch b cross join member m
      returning id,target_installment_ref_id`, [tag]);
    const installment = (code: string) => ({
      cod_parcela: code, cod_usuario: tag, due_date_text: "2026-12-02", installment_type: "orto",
      boleto_code: "123", pix_code: null, card_payment_link: null, situation: "open",
      payment_description: "ABERTO", configured_payment_description: "PIX", payment_date_text: null,
      paid_amount_cents: null, base_amount_cents: 12345678901, fine_amount_cents: 1, interest_amount_cents: 2,
      additional_amount_cents: 3, discount_amount_cents: 4, final_amount_cents: 12345678903,
      plan_type: "familiar", observation: "a"
    });
    const before = [installment("P1"), installment("P2"), installment("P3")];
    const plans = [{ plan_type: "familiar", installments_count: 3, total_amount_cents: 37037036709 }];
    const history = (rows: unknown[]) => client.query(SYNC_INSTALLMENTS_SQL, [link.id, JSON.stringify(rows), "P1"]);
    const totals = (rows: unknown[]) => client.query(SYNC_PLAN_TOTALS_SQL, [link.id, JSON.stringify(rows)]);
    const inspect = async (table: "member_installments" | "member_plan_totals") =>
      (await client.query(`select to_jsonb(x)-'{id,created_at,updated_at,campaign_batch_member_id}'::text[] as fields
        from ${table} x where campaign_batch_member_id=$1 order by 1`, [link.id])).rows.map(r => r.fields);

    expect((await history(before)).rowCount).toBe(3);
    expect((await totals(plans)).rowCount).toBe(1);
    await client.query("update member_target_installments set configured_payment_description='BOLETO' where id=$1", [link.target_installment_ref_id]);
    expect((await history(before)).rowCount).toBe(1);
    expect((await totals(plans)).rowCount).toBe(0);
    expect((await client.query("select configured_payment_description from member_target_installments where id=$1",
      [link.target_installment_ref_id])).rows[0].configured_payment_description).toBe("PIX");
    const changes = [before[0], { ...before[1], paid_amount_cents: 0, observation: null, pix_code: "abc" }, installment("P4")];
    const newTotals = [{ ...plans[0], installments_count: 2 }, { plan_type: "novo", installments_count: 1, total_amount_cents: 8000 }];
    expect((await history(changes)).rowCount).toBe(3);
    expect((await totals(newTotals)).rowCount).toBe(2);
    const actual = await inspect("member_installments");
    expect(actual).toHaveLength(3);
    expect(actual).toEqual(expect.arrayContaining(changes));
    expect(await inspect("member_plan_totals")).toEqual(expect.arrayContaining(newTotals));
    await client.query("savepoint empty_response");
    await history([]);
    await totals([]);
    expect(await inspect("member_installments")).toEqual([]);
    expect(await inspect("member_plan_totals")).toEqual([]);
    await client.query("rollback to empty_response");
    expect(await inspect("member_installments")).toEqual(actual);
    expect(await inspect("member_plan_totals")).toEqual(expect.arrayContaining(newTotals));
  }), 30000);
