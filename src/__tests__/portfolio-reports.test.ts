import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { dbQuery, getDbPool } from "@/lib/db/pool";
import { getLateRecurrence, getPortfolioEvolution } from "@/lib/portfolio-report-data";
import { buildPortfolioReport, emptyScope, money, readPortfolioDays, readRecurrenceFilters,
  readReportScope, reportToday, shiftDay, type PortfolioSource } from "@/lib/portfolio-reports";

describe("Evolução com histórico observado", () => {
  const source: PortfolioSource = { startedOn: "2026-12-10", installmentCount: 2, partialBalance: 1000, undatedReceived: 500,
    changes: [{ date: "2026-12-10", pending: 10000, agreed: 2000, imported: 0 },
      { date: "2026-12-12", pending: -4000, agreed: 1000, imported: 2000 }],
    payments: [{ date: "2026-12-03", received: 1000, count: 1 }, { date: "2026-12-12", received: 5000, count: 1 }] };
  it("não inventa saldos antes da ativação e conserva os recebimentos informados pelo ERP", () => {
    const report = buildPortfolioReport(source, "2026-12-15", 30);
    expect(report.opening).toEqual({ pending: null, agreed: null });
    expect(report.points.filter(point => point.date < source.startedOn).every(point => point.pending === null)).toBe(true);
    expect(report.points.find(point => point.date === "2026-12-03")).toMatchObject({ received: 1000, pending: null });
    expect(report.points.find(point => point.date === source.startedOn)).toMatchObject({ pending: 10000, pendingChange: null });
    expect(report.points.at(-1)).toMatchObject({ pending: 6000, agreed: 3000 });
    expect(report.undatedReceived).toBe(500);
  });
  it("mantém dias sem movimento e divide a média por todos os dias", () => {
    const report = buildPortfolioReport(source, "2026-12-15", 30);
    expect(report.points).toHaveLength(30);
    expect(report.totals).toEqual({ received: 6000, imported: 2000 });
    expect(report.points.at(-1)?.received).toBe(0);
    expect(money(report.totals.received / report.points.length)).toMatch(/2,00/);
  });
  it("inclui saldo de abertura e reconcilia variações depois de começar o histórico", () => {
    const report = buildPortfolioReport(source, "2026-12-15", 4);
    expect(report.opening).toEqual({ pending: 10000, agreed: 2000 });
    let balance = report.opening.pending!;
    for (const point of report.points) {
      balance += point.pendingChange!;
      expect(point.pending).toBe(balance);
    }
  });
  it("valida IDs, datas e limites antes do SQL", () => {
    expect(() => readReportScope(new URLSearchParams("campaignId=inválido"))).toThrow();
    expect(() => readReportScope(new URLSearchParams("plan=inválido"))).toThrow();
    expect(() => readPortfolioDays(new URLSearchParams("days=100000"))).toThrow();
    expect(() => readRecurrenceFilters(new URLSearchParams("from=2026-02-31"), "2026-12-15")).toThrow();
    expect(() => readRecurrenceFilters(new URLSearchParams("to=2026-12-16"), "2026-12-15")).toThrow();
    expect(() => readRecurrenceFilters(new URLSearchParams("bucket=4"))).toThrow();
    expect(() => readRecurrenceFilters(new URLSearchParams("page=-1"))).toThrow();
  });
});

const integration = ["odontoart_pix_ci", "odontoart_pix_reports_test"].includes(process.env.DATABASE_NAME ?? "") && process.env.DATABASE_HOST === "127.0.0.1";
describe.skipIf(!integration)("Relatórios e captura de saldo no PostgreSQL", () => {
  it("interpreta o calendário do ERP durante uma consulta paralela", async () => {
    const client = await getDbPool().connect();
    try {
      await client.query("begin");
      await client.query("set local debug_parallel_query = on");
      const result = await client.query<{ day: string | null }>(
        `select public.portfolio_report_date_v1(value)::text as day
         from unnest($1::text[]) with ordinality as dates(value, position) order by position`,
        [["29/02/2000", "29/02/1900", "2024-02-29", "31/04/2024", "00/01/2024", "12/31/69", "01/01/70"]]
      );
      expect(result.rows.map(row => row.day)).toEqual(["2000-02-29", null, "2024-02-29", null, null, "2069-12-31", "1970-01-01"]);
    } finally {
      try { await client.query("rollback"); } finally { client.release(); }
    }
  });
  it("rejeita datas impossíveis e aceita os formatos existentes do ERP", async () => {
    const result = await dbQuery<{ parsed: (string | null)[] }>(`select array[
      portfolio_report_date_v1('31/02/2026')::text,
      portfolio_report_date_v1('2026-12-03T09:00:00')::text,
      portfolio_report_date_v1('03/12/2026')::text,
      portfolio_report_date_v1('12/03/26')::text,
      portfolio_report_date_v1('2026-13-01')::text] as parsed`);
    expect(result.rows[0].parsed).toEqual([null, "2026-12-03", "2026-12-03", "2026-12-03", null]);
  });
  it("deduplica vínculos, separa parcial de quitação e registra somente mudanças de saldo", async () => {
    const token = randomUUID();
    const today = reportToday();
    const due = shiftDay(today, -10), payment = shiftDay(today, -5);
    const campaignIds: string[] = [], memberIds: string[] = [];
    try {
      for (const suffix of ["A", "B"]) campaignIds.push((await dbQuery<{ id: string }>("insert into campaigns(name) values ($1) returning id", [token + suffix])).rows[0].id);
      const batches: string[] = [];
      for (const campaign of campaignIds) batches.push((await dbQuery<{ id: string }>("insert into campaign_batches(campaign_id,name) values($1,$2) returning id", [campaign, token])).rows[0].id);
      const member = (await dbQuery<{ id: string }>("insert into members(cpf,cpf_hash,name,external_user_code) values($1,$1,'Associado relatório','TESTE') returning id", [token])).rows[0].id;
      memberIds.push(member);
      const targets: string[] = [];
      const linksByBatch = batches.map(() => [] as string[]);
      const fixtures = [
        { status: "paid", paid: 10000, pending: 0, due, payment },
        { status: "paid", paid: 6000, pending: 4000, due, payment },
        { status: "paid", paid: 10000, pending: 0, due, payment: due },
        { status: "agreed", paid: 0, pending: 0, due, payment: null },
        { status: "excluded", paid: 0, pending: 0, due, payment: null },
        { status: "unpaid", paid: 0, pending: 10000, due: today, payment: null },
        { status: "paid", paid: 10000, pending: 0, due, payment: "31/02/2026" }
      ];
      for (const [index, row] of fixtures.entries()) {
        const code = token + index;
        const target = (await dbQuery<{ id: string }>(`insert into member_target_installments
          (member_id, external_installment_code, installment_type, due_date_text, payment_date_text,
           amount_cents, paid_amount_cents, pending_amount_cents, payment_status, payment_status_source)
          values($1,$2,'clinico',$3,$4,10000,$5,$6,$7,'erp_explicit') returning id`,
        [member, code, row.due, row.payment, row.paid, row.pending, row.status])).rows[0].id;
        targets.push(target);
        for (const [i, batch] of batches.entries()) {
          const link = await dbQuery<{ id: string }>(`insert into campaign_batch_members
            (campaign_id,batch_id,member_id,target_installment_id,target_installment_ref_id,due_date_text,
             installment_amount_cents,payment_amount_cents,total_pending_amount_cents,payment_status,payment_status_source,processing_status)
            values($1,$2,$3,$4,$5,$6,10000,$7,$8,$9,'erp_explicit','completed') returning id`,
          [campaignIds[i], batch, member, code, target, row.due, row.paid, row.pending, row.status]);
          linksByBatch[i].push(link.rows[0].id);
        }
      }
      const filters = { ...readRecurrenceFilters(new URLSearchParams(), today), campaigns: campaignIds };
      const report = await getLateRecurrence(filters, today);
      expect(report).toMatchObject({ memberCount: 1, recurrent: 1, latePaid: 1, open: 1, matchedCount: 1 });
      expect(report.buckets.map(bucket => bucket.count)).toEqual([0, 0, 1, 0]);
      const eligibleLinks = linksByBatch.flatMap(links => [links[0], links[1], links[2], links[5]]);
      const first = report.members[0];
      expect(first).toMatchObject({ total: 4, late: 2, pending: 4000, rate: 50, href: "/associados/" + eligibleLinks.sort()[0] });
      expect(first.items).toHaveLength(4);
      expect(first.items[0]).toMatchObject({ id: targets[5], outcome: "dueToday", days: 0, payment: null });
      expect(first.items.find(item => item.id === targets[0])).toMatchObject({ outcome: "latePaid", days: 5, payment });
      expect(first.items.find(item => item.id === targets[1])).toMatchObject({ outcome: "open", days: 10, payment, pending: 4000 });
      expect(first.items.find(item => item.id === targets[2])).toMatchObject({ outcome: "onTime", days: 0, payment: due });
      const narrowed = await getLateRecurrence({ ...filters, batches: [batches[1]], plan: "clinico",
        from: due, to: due, search: "teste", bucket: 2 }, today);
      expect(narrowed.members).toMatchObject([{ total: 3, late: 2, href: "/associados/" + linksByBatch[1].slice(0, 3).sort()[0] }]);
      expect(narrowed.monthly).toEqual([{ month: due.slice(0, 7), paid: 1, open: 1 }]);
      expect((await getLateRecurrence({ ...filters, campaigns: [campaignIds[0]], batches: [batches[1]] })).memberCount).toBe(0);
      expect(await getLateRecurrence({ ...filters, bucket: 0 }, today)).toMatchObject({
        memberCount: 1, recurrent: 1, matchedCount: 0, members: [], monthly: report.monthly
      });
      expect((await getLateRecurrence({ ...filters, search: "não existe" })).matchedCount).toBe(0);
      expect((await getLateRecurrence({ ...filters, page: 99 })).page).toBe(0);
      const evolution = await getPortfolioEvolution({ ...emptyScope, campaigns: campaignIds }, 30, today);
      expect(evolution).toMatchObject({ installmentCount: 7, partialBalance: 4000, undatedReceived: 10000 });
      expect(evolution.totals.received).toBe(26000);
      expect(evolution.points.at(-1)).toMatchObject({ pending: 14000, agreed: 10000 });
      // A captura pode ter iniciado antes da criação das parcelas deste teste.
      for (const point of evolution.points.slice(0, -1)) {
        expect(point.pending).toBe(point.date < evolution.startedOn ? null : 0);
      }

      const snapshot = () => dbQuery(`select pending_cents, agreed_cents, recorded_at::text, xmin::text from portfolio_daily_balances where target_installment_id=$1`, [targets[1]]);
      const before = (await snapshot()).rows;
      await dbQuery("update member_target_installments set pending_amount_cents=pending_amount_cents, financial_observed_at=now() where id=$1", [targets[1]]);
      expect((await snapshot()).rows).toEqual(before);
      await dbQuery("update member_target_installments set pending_amount_cents=2000, paid_amount_cents=8000 where id=$1", [targets[1]]);
      const changed = await snapshot();
      expect(changed.rows).toHaveLength(1);
      expect(Number(changed.rows[0].pending_cents)).toBe(2000);
      const after = await getPortfolioEvolution({ ...emptyScope, campaigns: campaignIds }, 30, today);
      expect(after.points.at(-1)?.pending).toBe(12000);
      await dbQuery("update campaign_batch_members set deleted_at=now() where campaign_id=any($1::uuid[])", [campaignIds]);
      expect((await getPortfolioEvolution({ ...emptyScope, campaigns: campaignIds }, 30, today)).hasData).toBe(false);
    } finally {
      for (const id of campaignIds) await dbQuery("delete from campaigns where id=$1", [id]);
      for (const id of memberIds) await dbQuery("delete from members where id=$1", [id]);
    }
  });
});
