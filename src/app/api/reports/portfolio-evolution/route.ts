import { requireApiUser } from "@/lib/auth/require-api-user";
import { fail, ok } from "@/lib/http/api-response";
import { getPortfolioEvolution } from "@/lib/portfolio-report-data";
import { readPortfolioDays, readReportScope } from "@/lib/portfolio-reports";

export async function GET(request: Request) {
  const auth = await requireApiUser(["administrador", "operador", "visualizador"]);
  if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  let scope, days;
  try { scope = readReportScope(params); days = readPortfolioDays(params); }
  catch (error) { return fail("VALIDATION_ERROR", error instanceof Error ? error.message : "Filtros inválidos.", 400); }
  try { return ok(await getPortfolioEvolution(scope, days)); }
  catch (error) {
    console.error("[PORTFOLIO_EVOLUTION_FAILED]", { message: error instanceof Error ? error.message : "Erro desconhecido" });
    return fail("DATABASE_ERROR", "Não foi possível carregar a evolução da carteira.", 500);
  }
}
