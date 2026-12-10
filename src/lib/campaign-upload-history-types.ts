export type UploadSourceFields = {
  name: string;
  associatedCode: string;
  installmentCode: string;
  amount: string;
  cpf: string;
  dueDate: string;
  type: string;
};

export type UploadSourceRow = { line: number; fields: UploadSourceFields };

export type HistoryBatch = {
  id: string; campaign_id: string; campaign_name: string; batch_name: string;
  active: boolean; latest_at: string; records: number; upload_count: number;
};
export type HistoryUpload = {
  id: string; created_at: string; uploaded_by_name: string;
  row_count: number; imported_count: number; batch_name: string; campaign_name: string;
};
export type HistoryRow = {
  id: string; ordinal: number | null; source_line: number | null;
  source_fields: UploadSourceFields; imported: boolean | null; reason: string | null;
  payment_status: string | null; pending_amount_cents: number | null; other_count: number;
};
export type HistoryLink = { campaign_id: string; campaign_name: string; batch_id: string; batch_name: string };
export type HistoryPage<T> = { rows: T[]; total: number };
export type HistoryRowsPage = HistoryPage<HistoryRow> & { paid: number; not_confirmed: number; unknown: number };
export type HistoryRowFilters = {
  batchId: string; uploadId?: string; page: number;
  search: string; paid: "all" | "yes" | "no"; other: "all" | "yes" | "no";
};
export const HISTORY_PAGE_SIZE = 50;
