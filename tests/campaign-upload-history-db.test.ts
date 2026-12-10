import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { recordCampaignUpload } from "@/lib/campaign-upload-history-write";
import { getHistoryBatch, getHistoryOtherLots, listHistoryBatches, listHistoryRows } from "@/lib/campaign-upload-history-read";
import type { UploadSourceRow } from "@/lib/campaign-upload-history-types";

const describeDatabase = process.env.CI === "true" ? describe.sequential : describe.skip;
describeDatabase("historico de uploads no PostgreSQL", () => {
  it("preserva recibos por lote, pagamento parcial, identidade canônica e paginação", async () => {
    const pool = new Pool({
      host: process.env.DATABASE_HOST, port: Number(process.env.DATABASE_PORT ?? "5432"),
      database: process.env.DATABASE_NAME, user: process.env.DATABASE_USER,
      password: process.env.DATABASE_PASSWORD, max: 1,
      ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : false
    });
    const client = await pool.connect();
    try {
      await client.query("begin");
      const token = randomUUID();
      const campaignName = "Histórico " + token;
      const campaign = (await client.query<{ id: string }>(
        "insert into campaigns(name,status) values ($1,'rascunho') returning id", [campaignName]
      )).rows[0];
      const otherCampaign = (await client.query<{ id: string }>(
        "insert into campaigns(name,status) values ($1,'rascunho') returning id", ["Outra " + token]
      )).rows[0];
      const batch = (await client.query<{ id: string }>(
        "insert into campaign_batches(campaign_id,name) values ($1,'Lote origem') returning id", [campaign.id]
      )).rows[0];
      const otherBatch = (await client.query<{ id: string }>(
        "insert into campaign_batches(campaign_id,name) values ($1,'Lote origem') returning id", [otherCampaign.id]
      )).rows[0];
      const deletedBatch = (await client.query<{ id: string }>(
        "insert into campaign_batches(campaign_id,name) values ($1,'Lote excluído') returning id", [otherCampaign.id]
      )).rows[0];
      const member = (await client.query<{ id: string }>(
        "insert into members(cpf,cpf_hash,name,external_user_code) values ($1,$2,'Pessoa A',$3) returning id",
        ["12345678901", "history-a-" + token, "A-" + token]
      )).rows[0];
      const unrelated = (await client.query<{ id: string }>(
        "insert into members(cpf,cpf_hash,name,external_user_code) values ($1,$2,'Pessoa B',$3) returning id",
        ["12345678902", "history-b-" + token, "B-" + token]
      )).rows[0];

      for (const [cid, bid, mid, code, status] of [
        [campaign.id, batch.id, member.id, "77", "paid"],
        [otherCampaign.id, otherBatch.id, member.id, "77", "paid"],
        [otherCampaign.id, deletedBatch.id, member.id, "77", "paid"],
        [otherCampaign.id, deletedBatch.id, unrelated.id, "77", "unpaid"],
        [campaign.id, batch.id, member.id, "78", "unpaid"]
      ]) {
        await client.query(`
          insert into campaign_batch_members(campaign_id,batch_id,member_id,target_installment_id,
            installment_amount_cents,payment_status,payment_status_source,payment_amount_cents,
            total_pending_amount_cents,processing_status)
          values ($1,$2,$3,$4,5000,$5,'erp_explicit',case when $5='paid' then 2000 else 0 end,
            case when $5='paid' then 3000 else 5000 end,'completed')`,
          [cid,bid,mid,code,status]);
      }
      await client.query("select recalculate_batch_totals_many($1::uuid[])", [[batch.id, otherBatch.id, deletedBatch.id]]);
      await client.query("update campaign_batches set deleted_at=now() where id=$1", [deletedBatch.id]);

      const row = (line: number, code: string, amount: string): UploadSourceRow => ({
        line, fields: { name: "Original", associatedCode: "A-" + token,
          installmentCode: code, amount, cpf: "00123456789", dueDate: "10/12/2026", type: "Clínico" }
      });
      const sourceRows = [row(2,"77","123,45"), row(3,"78","50,00"), row(4,"99","inválido"),
        ...Array.from({ length: 49 }, (_, i) => row(i+5,"99","inválido"))];
      const inspectedRows = sourceRows.map(s => ({
        line: s.line, associatedCode: s.fields.associatedCode, targetInstallmentId: s.fields.installmentCode
      }));
      const input = {
        campaign: { id: campaign.id, name: campaignName },
        batch: { id: batch.id, name: "Lote origem" }, uploadedBy: randomUUID(),
        uploadedByName: "Operador teste", sourceRows, inspectedRows,
        issues: sourceRows.slice(2).map(s => ({ line:s.line, reason: "Valor inválido" })),
        importedSourceLines: new Set([2,3]), memberIdByCode: new Map([["A-" + token, member.id]])
      };
      const original = await recordCampaignUpload(client, input);
      const later = await recordCampaignUpload(client, { ...input, importedSourceLines: new Set<number>(),
        issues: sourceRows.map(s => ({ line:s.line, reason:"Já existente ou inválida" })) });
      const grouped = await listHistoryBatches({ campaign: campaignName, batch:"Lote origem", page:1 }, client);
      expect(grouped.total).toBe(1);
      expect(grouped.rows[0]).toMatchObject({ id:batch.id, upload_count:2, active:true });
      const detail = await getHistoryBatch(batch.id, 1, client);
      expect(detail?.uploads.total).toBe(2);
      expect(detail?.uploads.rows.map(u => u.id)).toContain(later);

      const filters = { batchId:batch.id, uploadId:original, page:1, search:"", paid:"all" as const, other:"all" as const };
      const first = await listHistoryRows(filters, client);
      expect(first).toMatchObject({ total:52, paid:1, not_confirmed:51, unknown:50 });
      expect(first?.rows).toHaveLength(50);
      const paid = first!.rows[0];
      expect(paid).toMatchObject({ payment_status:"paid", pending_amount_cents:3000, other_count:1, imported:true });
      expect(paid.source_fields.amount).toBe("123,45");
      expect(first!.rows[1]).toMatchObject({ payment_status:"unpaid", other_count:0 });
      expect(first!.rows[2]).toMatchObject({ payment_status:null, reason:"Valor inválido", imported:false });
      expect((await listHistoryRows({ ...filters, page:2 }, client))?.rows).toHaveLength(2);
      expect((await listHistoryRows({ ...filters, paid:"yes" }, client))?.total).toBe(1);
      expect((await listHistoryRows({ ...filters, other:"yes" }, client))?.total).toBe(1);
      expect(await getHistoryOtherLots(batch.id,original,paid.id,client)).toEqual([
        { campaign_id:otherCampaign.id, campaign_name:"Outra " + token, batch_id:otherBatch.id, batch_name:"Lote origem" }
      ]);
      expect(await getHistoryOtherLots(otherBatch.id,original,paid.id,client)).toBeNull();
      expect(await listHistoryRows({ ...filters, uploadId:undefined }, client)).toMatchObject({ total:2, paid:1 });

      // History rows survive operational removal. The query still resolves the
      // exact canonical identity and does not count deleted links.
      await client.query("update campaign_batches set deleted_at=now() where id=$1", [batch.id]);
      expect((await getHistoryBatch(batch.id,1,client))?.batch.active).toBe(false);
      expect(await listHistoryRows({ ...filters, uploadId:undefined }, client)).toBeNull();
      expect((await listHistoryRows(filters,client))?.total).toBe(52);
      expect((await getHistoryOtherLots(batch.id,original,paid.id,client))?.length).toBe(1);
      // The archive is part of the caller transaction.
      await client.query("savepoint receipt");
      const rolledBack = await recordCampaignUpload(client, input);
      await client.query("rollback to receipt");
      expect(await listHistoryRows({ ...filters, uploadId:rolledBack }, client)).toBeNull();
    } finally {
      await client.query("rollback").catch(() => undefined);
      client.release();
      await pool.end();
    }
  }, 30000);
});
