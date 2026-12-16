import { LateRecurrenceReport } from "@/components/late-recurrence-report";
import { ReportUnavailable } from "@/components/report-unavailable";
import { getCurrentProfile } from "@/lib/auth";
import { getLateRecurrence } from "@/lib/portfolio-report-data";
import { readRecurrenceFilters, reportSearch, reportToday, type ReportScope } from "@/lib/portfolio-reports";
import { getSummaryAnalysisFilterOptions } from "@/lib/summary-analysis";

export async function RecurrencePanel({ scope }: { scope: ReportScope }) {
  if (!(await getCurrentProfile())?.ativo) return null;
  try {
    const today = reportToday();
    const query = reportSearch(scope);
    const filters = readRecurrenceFilters(new URLSearchParams(query), today);
    const [report, options] = await Promise.all([getLateRecurrence(filters, today), getSummaryAnalysisFilterOptions()]);
    return <LateRecurrenceReport key={query} initialReport={report} initialFilters={filters} options={options} />;
  } catch (error) {
    console.error("[RECURRENCE_PANEL_FAILED]", { campaigns: scope.campaigns.length, batches: scope.batches.length, error });
    return <ReportUnavailable title="Reincidência de atraso" />;
  }
}
