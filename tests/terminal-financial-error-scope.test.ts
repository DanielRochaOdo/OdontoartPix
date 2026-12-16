import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function source(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("terminal financial error scope", () => {
  it("mantem paid, agreed e excluded fora dos reprocessamentos de erro", () => {
    const filtered = source("src/app/api/associados/reprocessar-erros-filtrados/route.ts");
    const dashboard = source("src/lib/dashboard-error-absorption.ts");
    const worker = source("src/lib/local-processing-worker.ts");

    expect(filtered).toContain("payment_status is null or payment_status not in ('paid', 'agreed', 'excluded')");
    expect(dashboard).toContain("cbm.payment_status is null or cbm.payment_status not in ('paid', 'agreed', 'excluded')");
    expect(worker).toContain("cbm.payment_status is null or cbm.payment_status not in ('paid','agreed','excluded')");
  });

  it("faz o worker persistir a verdade tipada do analisador sem reclassificar pagamento", () => {
    const worker = source("src/lib/local-processing-worker.ts");

    expect(worker).toContain("analysis.targetFinancialState");
    expect(worker).toContain("financial.paymentStatus");
    expect(worker).toContain("financial.paymentStatusSource");
    expect(worker).toContain("financial.pendingAmountCents");
    expect(worker).not.toContain("function explicitPayment");
    expect(worker).not.toContain("const isPaid =");
  });

  it("mantem a reparacao historica de paid/agreed e adiciona EXCLUIDA em migration posterior", () => {
    const historicalMigration = source("db/migrations/022_repair_terminal_financial_processing_state.sql");
    const excludedMigration = source("db/migrations/031_excluded_financial_truth.sql");

    expect(historicalMigration).toContain("cbm.payment_status in ('paid', 'agreed')");
    expect(historicalMigration).toContain("processing_status = 'completed'");
    expect(historicalMigration).toContain("pj.target_member_link_id = cbm.id");
    expect(historicalMigration).toContain("pj.processing_scope = 'member'");
    expect(historicalMigration).toContain("pj.status in ('queued', 'running', 'paused', 'deferred')");
    expect(historicalMigration).toContain("values (22, 'repair_terminal_financial_processing_state')");
    expect(excludedMigration).toContain("payment_status = 'excluded'");
    expect(excludedMigration).toContain("payment_status_source = 'erp_excluded'");
    expect(excludedMigration).toContain("processing_status = 'completed'");
  });
});
