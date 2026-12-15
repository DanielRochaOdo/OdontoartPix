import Link from "next/link";
import { PortfolioEvolutionPanel } from "@/components/financial-report-panels";
import { PageHeader } from "@/components/page-header";
import { PageSurface } from "@/components/page-surface";
import { SummaryAnalysisDashboard } from "@/components/summary-analysis-dashboard";
import {
  getSummaryAnalysisFilterOptions,
  getSummaryAnalysisMetrics
} from "@/lib/summary-analysis";
import { getSummaryAnalysisSettings } from "@/lib/summary-analysis-settings";

export const dynamic = "force-dynamic";

function ReportNavigation({ evolution = false }: { evolution?: boolean }) {
  return <nav aria-label="Relatórios de resumo" className="mt-5 flex gap-1 overflow-x-auto border-b border-subtle">
    {[{ href: "/resumo-analise", label: "Resumo financeiro", active: !evolution }, { href: "/resumo-analise?tab=evolucao", label: "Evolução da carteira", active: evolution }].map(tab =>
      <Link key={tab.href} href={tab.href} aria-current={tab.active ? "page" : undefined} className={"shrink-0 border-b-[3px] px-4 py-3 text-[13px] font-bold " + (tab.active ? "border-brand text-brand" : "border-transparent text-secondary hover:text-primary")}>{tab.label}</Link>)}
  </nav>;
}

export default async function SummaryAnalysisPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const params = (await searchParams) ?? {};
  if (params.tab === "evolucao") {
    const values = (value: string | string[] | undefined) => value ? (Array.isArray(value) ? value : [value]) : [];
    const days = [30, 60, 90, 180].includes(Number(params.days)) ? Number(params.days) : 90;
    return <PageSurface>
      <PageHeader title="Resumo e Análise" description="Saldo da carteira, recebimentos e movimentações ao longo do tempo." />
      <ReportNavigation evolution />
      <PortfolioEvolutionPanel scope={{ campaigns: values(params.campaignId), batches: values(params.batchId), plan: typeof params.plan === "string" ? params.plan : "all" }} days={days} />
    </PageSurface>;
  }
  const [metrics, settings, filterOptions] = await Promise.all([
    getSummaryAnalysisMetrics(),
    getSummaryAnalysisSettings(),
    getSummaryAnalysisFilterOptions()
  ]);

  return (
    <PageSurface>
      <PageHeader
        eyebrow="Análises"
        title="Resumo e Análise"
        description="Visão consolidada de disparos, custos e retorno financeiro por campanha, lote e vencimento."
      />
      <ReportNavigation />
      <SummaryAnalysisDashboard
        initialFrom=""
        initialTo=""
        initialMetrics={metrics}
        filterOptions={filterOptions}
        dispatchUnitCostCents={settings.dispatchUnitCostCents}
      />
    </PageSurface>
  );
}
