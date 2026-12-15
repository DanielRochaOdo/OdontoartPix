import { getCurrentProfile } from "@/lib/auth";
import { getSummaryAnalysisFilterOptions } from "@/lib/summary-analysis";
import { getLateRecurrence, getPortfolioEvolution } from "@/lib/portfolio-report-data";
import { readRecurrenceFilters, readReportScope, reportSearch, type ReportScope } from "@/lib/portfolio-reports";
import { PortfolioEvolution } from "@/components/portfolio-evolution";
import { LateRecurrenceReport } from "@/components/late-recurrence-report";

function ReportUnavailable({ title }: { title: string }) {
  return <section className="odonto-card mt-6 p-5"><h2 className="text-xl font-bold text-primary">{title}</h2>
    <p role="alert" className="mt-2 text-sm text-primary">Não foi possível carregar este relatório. Confira os filtros e atualize a página para tentar novamente.</p></section>;
}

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

export async function RecurrencePanel({ scope }: { scope: ReportScope }) {
  if (!(await getCurrentProfile())?.ativo) return null;
  try {
    const filters = readRecurrenceFilters(new URLSearchParams(reportSearch(scope)));
    const [report, options] = await Promise.all([getLateRecurrence(filters), getSummaryAnalysisFilterOptions()]);
    return <LateRecurrenceReport key={reportSearch(scope)} initialReport={report} initialFilters={filters} options={options} />;
  } catch (error) {
    console.error("[RECURRENCE_PANEL_FAILED]", { message: error instanceof Error ? error.message : "Erro desconhecido" });
    return <ReportUnavailable title="Reincidência de atraso" />;
  }
}
