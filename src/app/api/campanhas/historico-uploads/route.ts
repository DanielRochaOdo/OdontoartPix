import { z } from "zod";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { fail, ok } from "@/lib/http/api-response";
import { listHistoryBatches, getHistoryBatch, listHistoryRows, getHistoryOtherLots } from "@/lib/campaign-upload-history-read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const Page = z.coerce.number().int().min(1).max(100000).default(1);
const Text = z.string().trim().max(160).default("");
const DateOnly = z.iso.date().optional();
const Filter = z.enum(["all", "yes", "no"]).default("all");
const Params = z.discriminatedUnion("view", [
  z.object({ view: z.literal("list"), page: Page, campaign: Text, batch: Text, from: DateOnly, to: DateOnly }),
  z.object({ view: z.literal("batch"), batchId: z.string().uuid(), page: Page }),
  z.object({ view: z.literal("rows"), batchId: z.string().uuid(), uploadId: z.string().uuid().optional(), page: Page, search: Text, paid: Filter, other: Filter }),
  z.object({ view: z.literal("links"), batchId: z.string().uuid(), uploadId: z.string().uuid().optional(), rowId: z.string().uuid() })
]);

export async function GET(request: Request) {
  const auth = await requireApiUser(["administrador", "operador", "visualizador"]);
  if (!auth.ok) return auth.response;
  const parsed = Params.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return fail("VALIDATION_ERROR", "Filtros inválidos.", 400);
  try {
    const p = parsed.data;
    if (p.view === "list" && p.from && p.to && p.from > p.to) {
      return fail("VALIDATION_ERROR", "Período inválido.", 400);
    }
    const data = p.view === "list" ? await listHistoryBatches(p)
      : p.view === "batch" ? await getHistoryBatch(p.batchId, p.page)
      : p.view === "rows" ? await listHistoryRows(p)
      : await getHistoryOtherLots(p.batchId, p.uploadId, p.rowId);
    if (data === null) return fail("NOT_FOUND", "Registro do histórico não encontrado.", 404);
    const response = ok(data);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch {
    // Do not emit the spreadsheet's personal data in application logs.
    console.error("[CAMPAIGN_UPLOAD_HISTORY_READ_FAILED]");
    return fail("DATABASE_ERROR", "Não foi possível consultar o histórico de uploads.", 500);
  }
}
