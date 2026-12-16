import { requireApiUser } from "@/lib/auth/require-api-user";
import { fail, ok } from "@/lib/http/api-response";
import { getLateRecurrence } from "@/lib/portfolio-report-data";
import { readRecurrenceFilters, reportToday } from "@/lib/portfolio-reports";

export async function GET(request: Request) {
  const auth = await requireApiUser(["administrador", "operador", "visualizador"]);
  if (!auth.ok) return auth.response;
  const today = reportToday();
  let filters;
  try { filters = readRecurrenceFilters(new URL(request.url).searchParams, today); }
  catch (error) { return fail("VALIDATION_ERROR", error instanceof Error ? error.message : "Filtros inválidos.", 400); }
  try { return ok(await getLateRecurrence(filters, today)); }
  catch (error) {
    console.error("[LATE_RECURRENCE_FAILED]", {
      from: filters.from, to: filters.to, page: filters.page, bucket: filters.bucket,
      campaigns: filters.campaigns.length, batches: filters.batches.length, error
    });
    return fail("DATABASE_ERROR", "Não foi possível carregar a reincidência de atraso.", 500);
  }
}
