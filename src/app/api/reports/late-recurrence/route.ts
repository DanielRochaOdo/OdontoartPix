import { requireApiUser } from "@/lib/auth/require-api-user";
import { fail, ok } from "@/lib/http/api-response";
import { getLateRecurrence } from "@/lib/portfolio-report-data";
import { readRecurrenceFilters } from "@/lib/portfolio-reports";

export async function GET(request: Request) {
  const auth = await requireApiUser(["administrador", "operador", "visualizador"]);
  if (!auth.ok) return auth.response;
  let filters;
  try { filters = readRecurrenceFilters(new URL(request.url).searchParams); }
  catch (error) { return fail("VALIDATION_ERROR", error instanceof Error ? error.message : "Filtros inválidos.", 400); }
  try { return ok(await getLateRecurrence(filters)); }
  catch (error) {
    console.error("[LATE_RECURRENCE_FAILED]", { message: error instanceof Error ? error.message : "Erro desconhecido" });
    return fail("DATABASE_ERROR", "Não foi possível carregar a reincidência de atraso.", 500);
  }
}
