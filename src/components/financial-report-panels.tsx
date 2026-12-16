import { getCurrentProfile } from "@/lib/auth";
import { getSummaryAnalysisFilterOptions } from "@/lib/summary-analysis";
import { getPortfolioEvolution } from "@/lib/portfolio-report-data";
import { readReportScope, reportSearch, type ReportScope } from "@/lib/portfolio-reports";
import { PortfolioEvolution } from "@/components/portfolio-evolution";
import { ReportUnavailable } from "@/components/report-unavailable";

export async function PortfolioEvolutionPanel({ scope, days, compact = false }: { scope: ReportScope; days: number; compact?: boolean }) {
  if (!(await getCurrentProfile())?.ativo) return null;
  try {
    const validScope = readReportScope(new URLSearchParams(reportSearch(scope)));
    const [report, options] = await Promise.all([getPortfolioEvolution(validScope, days), compact ? Promise.resolve({ campaigns: [], batches: [] }) : getSummaryAnalysisFilterOptions()]);
    return <PortfolioEvolution key={reportSearch(validScope, { days })} initialReport={report} initialScope={validScope} options={options} compact={compact} />;
  } catch (error) {
    console.error("[PORTFOLIO_PANEL_FAILED]", { message: error instanceof Error ? error.message : "Erro desconhecido" });
    return <ReportUnavailable title="Evolução diária da carteira" />;
  }
}
