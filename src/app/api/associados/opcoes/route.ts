import { z } from "zod";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { getAssociadosCardFilterOptionFacet, getAssociadosCardFilterOptions } from "@/lib/associados-paginated";
import { AssociadosFiltersSchema } from "@/lib/associados-filter-schema";
import { fail, ok } from "@/lib/http/api-response";

export const dynamic = "force-dynamic";

// Pontualidade usa o catálogo completo apenas ao abrir os filtros complementares.
export async function GET() {
  const auth = await requireApiUser(["administrador", "operador", "visualizador"]);
  if (!auth.ok) return auth.response;
  try {
    const response = ok(await getAssociadosCardFilterOptions());
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    console.error("[ASSOCIADOS_FILTER_OPTIONS_FAILED]", { error });
    return fail("DATABASE_ERROR", "Não foi possível carregar as opções dos filtros de Associados.", 500);
  }
}

const BodySchema = z.object({
  filters: AssociadosFiltersSchema.default({}),
  facet: z.enum(["status", "payment", "receipt", "installmentType", "campaign", "batch"])
});

export async function POST(request: Request) {
  const auth = await requireApiUser(["administrador", "operador", "visualizador"]);
  if (!auth.ok) return auth.response;
  const body = BodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return fail("VALIDATION_ERROR", "Filtro ou categoria inválidos.", 400);

  try {
    const options = await getAssociadosCardFilterOptionFacet(body.data.filters, body.data.facet);
    return ok({ facet: body.data.facet, options });
  } catch (error) {
    console.error("[ASSOCIADOS_FACET_FAILED]", { message: error instanceof Error ? error.message : "Erro desconhecido" });
    return fail("DATABASE_ERROR", "Não foi possível consultar as opções do filtro.", 500);
  }
}
