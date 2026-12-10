import type { PoolClient } from "pg";
import type { ImportInspectionRow } from "@/lib/imports";
import type { UploadSourceRow } from "@/lib/campaign-upload-history-types";
import { clientQuery } from "@/lib/db/transaction";

type ReceiptInput = {
  campaign: { id: string; name: string };
  batch: { id: string; name: string };
  uploadedBy: string;
  uploadedByName: string;
  sourceRows: UploadSourceRow[];
  inspectedRows: ImportInspectionRow[];
  issues: { line: number; reason: string }[];
  importedSourceLines: ReadonlySet<number>;
  memberIdByCode: ReadonlyMap<string, string>;
};

export async function recordCampaignUpload(client: PoolClient, input: ReceiptInput) {
  const inserted = await clientQuery<{ id: string }>(client,
    `insert into campaign_import_uploads
       (campaign_id, batch_id, campaign_name, batch_name, uploaded_by, uploaded_by_name, row_count, imported_count)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [input.campaign.id, input.batch.id, input.campaign.name, input.batch.name,
     input.uploadedBy, input.uploadedByName, input.sourceRows.length, input.importedSourceLines.size]);
  const uploadId = inserted.rows[0].id;
  const inspected = new Map(input.inspectedRows.map(row => [row.line, row]));
  const reasons = new Map(input.issues.map(issue => [issue.line, issue.reason]));
  for (let start = 0; start < input.sourceRows.length; start += 500) {
    const rows = input.sourceRows.slice(start, start + 500).map((row, index) => {
      const parsed = inspected.get(row.line);
      const associatedCode = parsed?.associatedCode ?? null;
      const imported = input.importedSourceLines.has(row.line);
      return {
        ordinal: start + index + 1,
        source_line: row.line,
        source_fields: row.fields,
        associated_code: associatedCode,
        installment_code: parsed?.targetInstallmentId ?? null,
        member_id: associatedCode ? input.memberIdByCode.get(associatedCode) ?? null : null,
        imported,
        reason: imported ? null : reasons.get(row.line) ?? "Registro não inserido."
      };
    });
    await clientQuery(client,
      `insert into campaign_import_upload_rows
         (upload_id, ordinal, source_line, source_fields, associated_code, installment_code,
          member_id, target_ref_id, imported, reason)
       select $1::uuid, r.ordinal, r.source_line, r.source_fields, r.associated_code, r.installment_code,
              coalesce(r.member_id, resolved.member_id), resolved.target_ref_id, r.imported, r.reason
         from jsonb_to_recordset($2::jsonb) as r(
           ordinal integer, source_line integer, source_fields jsonb, associated_code text,
           installment_code text, member_id uuid, imported boolean, reason text)
         left join lateral (
           select (array_agg(t.id))[1] as target_ref_id, (array_agg(t.member_id))[1] as member_id
             from (
               select t.id, t.member_id from member_target_installments t
               where r.member_id is not null and t.member_id = r.member_id
                 and t.external_installment_code = r.installment_code
               union all
               select t.id, t.member_id from members m
               join member_target_installments t on t.member_id = m.id
               where r.member_id is null and m.deleted_at is null
                 and m.external_user_code = r.associated_code
                 and t.external_installment_code = r.installment_code
               limit 2
             ) t
           having count(*) = 1
         ) resolved on true`,
      [uploadId, JSON.stringify(rows)]);
  }
  return uploadId;
}
