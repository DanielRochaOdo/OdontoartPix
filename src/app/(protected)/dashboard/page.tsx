import { PortfolioEvolutionPanel } from "@/components/financial-report-panels";
import Link from "next/link";
import { AnimatedNumber } from "@/components/animated-number";
import { DashboardAgreedMetricCard } from "@/components/dashboard-agreed-metric-card";
import { DashboardDonutCharts } from "@/components/dashboard-donut-charts";
import { DashboardFilters } from "@/components/dashboard-filters";
import { DashboardMetricCard } from "@/components/dashboard-metric-card";
import { DashboardPixMetricCard } from "@/components/dashboard-pix-metric-card";
import { ManualDashboardIcon, type ManualDashboardIconName } from "@/components/manual-dashboard-icon";
import { PageHeader } from "@/components/page-header";
import { PageSurface } from "@/components/page-surface";
import { canAdmin, getCurrentProfile } from "@/lib/auth";
import { getLocalBatches, getLocalCampaigns } from "@/lib/campaign-read";
import { getBatches, getCampaigns } from "@/lib/data";
import { DataAccessError } from "@/lib/errors/data-access-error";
import { getActiveGeneralSyncRun } from "@/lib/general-sync";
import { getDashboardMetrics, getDashboardPixPaidMetrics, getDashboardReceiptStatusMetrics } from "@/lib/metrics";
import { formatCurrencyBR } from "@/lib/money";
import { getProcessingScheduleView } from "@/lib/processing-settings";

export const dynamic = "force-dynamic";

function readSearchParamArray(value: string | string[] | undefined) {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).map((item) => item.trim()).filter(Boolean);
}

function buildMembersErrorHref(campaignIds: string[], batchIds: string[]) {
  const params = new URLSearchParams();
  params.set("status", "error");

  for (const campaignId of campaignIds) {
    params.append("campaign", campaignId);
  }

  for (const batchId of batchIds) {
    params.append("batch", batchId);
  }

  return `/associados?${params.toString()}`;
}

function MetricIcon({ label }: { label: string }) {
  const names: Record<string, ManualDashboardIconName> = {
    Associados: "consolidated",
    "Parcelas consolidadas": "parcels",
    "Valor pago via Pix": "paidValue",
    Pagos: "paid",
    "Nao pagos": "unpaid",
    Erros: "errors",
    "Valor total dos lotes": "totalValue",
    "Valor pago": "paidValue",
    Acordado: "totalValue",
    "Valor pendente": "pendingValue"
  };
  return <ManualDashboardIcon name={names[label] ?? "pendingValue"} className="h-9 w-9" />;
}

function metricIconClass(label: string) {
  if (label === "Associados") return "border-info bg-info-soft text-info";
  if (label === "Pagos" || label === "Valor pago via Pix" || label === "Valor pago") {
    return "border-success bg-success-soft text-success";
  }
  if (label === "Erros" || label === "Valor pendente") return "border-danger bg-danger-soft text-danger";
  return "border-brand bg-brand-soft text-brand";
}

export default async function DashboardPage({
  searchParams
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolvedSearchParams = (await searchParams) ?? {};
  const selectedCampaignIds = readSearchParamArray(resolvedSearchParams.campaignId);
  const selectedBatchIds = readSearchParamArray(resolvedSearchParams.batchId);
  const localDatabaseMode = Boolean(
    process.env.DATABASE_HOST?.trim() &&
    process.env.DATABASE_NAME?.trim() &&
    process.env.DATABASE_USER?.trim()
  );

  let metrics: Awaited<ReturnType<typeof getDashboardMetrics>> | null = null;
  let campaigns: Awaited<ReturnType<typeof getCampaigns>> = [];
  let batches: Awaited<ReturnType<typeof getBatches>> = [];
  let profile: Awaited<ReturnType<typeof getCurrentProfile>> | null = null;
  let activeGeneralSyncRun: Awaited<ReturnType<typeof getActiveGeneralSyncRun>> | null = null;
  let receiptStatuses: Awaited<ReturnType<typeof getDashboardReceiptStatusMetrics>> = [];
  let pixPaidMetrics: Awaited<ReturnType<typeof getDashboardPixPaidMetrics>> = { pixPaidAmountCents: 0 };
  let processingSchedule = await getProcessingScheduleView();
  let errorMessage: string | null = null;

  if (localDatabaseMode) {
    try {
      [metrics, campaigns, batches, profile, processingSchedule, receiptStatuses, pixPaidMetrics] = await Promise.all([
        getDashboardMetrics({
          campaignIds: selectedCampaignIds,
          batchIds: selectedBatchIds
        }),
        getLocalCampaigns(),
        getLocalBatches(),
        getCurrentProfile(),
        getProcessingScheduleView(),
        getDashboardReceiptStatusMetrics({
          campaignIds: selectedCampaignIds,
          batchIds: selectedBatchIds
        }).catch((error) => {
          console.error("[DASHBOARD_RECEIPT_STATUS_LOAD_FAILED]", {
            message: error instanceof Error ? error.message : "Erro desconhecido"
          });
          return [];
        }),
        getDashboardPixPaidMetrics({
          campaignIds: selectedCampaignIds,
          batchIds: selectedBatchIds
        }).catch((error) => {
          console.error("[DASHBOARD_PIX_PAID_LOAD_FAILED]", {
            message: error instanceof Error ? error.message : "Erro desconhecido"
          });
          return { pixPaidAmountCents: 0 };
        })
      ]);
      activeGeneralSyncRun = null;
    } catch (error) {
      console.error("[DASHBOARD_LOCAL_LOAD_FAILED]", {
        operation: error instanceof DataAccessError ? error.operation : "unknown",
        message: error instanceof Error ? error.message : "Erro desconhecido"
      });
      errorMessage = "Nao foi possivel carregar os indicadores do dashboard.";
    }
  } else {
    try {
      [metrics, campaigns, batches, profile, activeGeneralSyncRun, processingSchedule, receiptStatuses, pixPaidMetrics] = await Promise.all([
        getDashboardMetrics({
          campaignIds: selectedCampaignIds,
          batchIds: selectedBatchIds
        }),
        getCampaigns(),
        getBatches(),
        getCurrentProfile(),
        getActiveGeneralSyncRun(),
        getProcessingScheduleView(),
        getDashboardReceiptStatusMetrics({
          campaignIds: selectedCampaignIds,
          batchIds: selectedBatchIds
        }).catch((error) => {
          console.error("[DASHBOARD_RECEIPT_STATUS_LOAD_FAILED]", {
            message: error instanceof Error ? error.message : "Erro desconhecido"
          });
          return [];
        }),
        getDashboardPixPaidMetrics({
          campaignIds: selectedCampaignIds,
          batchIds: selectedBatchIds
        }).catch((error) => {
          console.error("[DASHBOARD_PIX_PAID_LOAD_FAILED]", {
            message: error instanceof Error ? error.message : "Erro desconhecido"
          });
          return { pixPaidAmountCents: 0 };
        })
      ]);
    } catch (error) {
      console.error("[DASHBOARD_METRICS_LOAD_FAILED]", {
        operation: error instanceof DataAccessError ? error.operation : "unknown",
        message: error instanceof Error ? error.message : "Erro desconhecido"
      });
      errorMessage = "Nao foi possivel carregar os indicadores do dashboard.";
    }
  }

  const pixPaidInstallmentCount = receiptStatuses.reduce((total, item) => {
    return item.label.toLocaleUpperCase("pt-BR").includes("PIX")
      ? total + item.installmentCount
      : total;
  }, 0);

  const dashboardScopeKey = `${selectedCampaignIds.slice().sort().join(",") || "all"}|${selectedBatchIds.slice().sort().join(",") || "all"}`;

  const cards = metrics
    ? [
        { label: "Associados", value: String(metrics.uniqueCpfs) },
        { label: "Parcelas consolidadas", value: String(metrics.totalCpfs) },
        {
          label: "Valor pago via Pix",
          value: formatCurrencyBR(pixPaidMetrics.pixPaidAmountCents)
        },
        { label: "Pagos", value: String(metrics.paid) },
        { label: "Nao pagos", value: String(metrics.unpaid) },
        { label: "Erros", value: String(metrics.errored) },
        {
          label: "Valor total dos lotes",
          value: formatCurrencyBR(metrics.totalBatchAmountCents)
        },
        {
          label: "Valor pago",
          value: formatCurrencyBR(metrics.totalPaidAmountCents)
        },
        {
          label: "Acordado",
          value: formatCurrencyBR(metrics.totalAgreedAmountCents)
        },
        {
          label: "Valor pendente",
          value: formatCurrencyBR(metrics.totalPendingAmountCents)
        }
      ]
    : [];

  const membersErrorHref = buildMembersErrorHref(selectedCampaignIds, selectedBatchIds);

  return (
    <PageSurface className="p-6 lg:p-7">
      <PageHeader
        eyebrow="Operação"
        title="Dashboard operacional"
        description="Indicadores consolidados de campanhas, processamento e pendencias financeiras."
        actions={
          <DashboardFilters
            campaigns={(campaigns ?? []).map((campaign) => ({
              id: campaign.id,
              name: campaign.name
            }))}
            batches={(batches ?? []).map((batch) => ({
              id: batch.id,
              campaign_id: batch.campaign_id,
              name: batch.name
            }))}
            selectedCampaignIds={selectedCampaignIds}
            selectedBatchIds={selectedBatchIds}
            canGeneralSync={canAdmin(profile?.role)}
            initialGeneralSyncRun={activeGeneralSyncRun}
            lastPulseAt={processingSchedule.lastPulseAt}
            lastPulseStatus={processingSchedule.lastPulseStatus}
            lastProcessingAt={processingSchedule.lastProcessingAt}
            nextProcessingAt={processingSchedule.nextProcessingAt}
            nextProcessingDue={processingSchedule.nextProcessingDue}
          />
        }
      />

      {canAdmin(profile?.role) ? <div id="dashboard-processing-slot" className="mt-5 w-full" /> : null}

      {errorMessage ? (
        <div className="mt-6 rounded-2xl border border-danger bg-danger-soft p-4 text-sm text-danger">
          {errorMessage}
        </div>
      ) : (
        <section className="mt-6 grid gap-5 xl:grid-cols-[minmax(560px,0.9fr)_minmax(680px,1.4fr)] xl:items-stretch">
          <div className="grid content-start gap-3 sm:grid-cols-2">
            {cards.map((card) => (
              card.label === "Valor pago via Pix" ? (
                <DashboardPixMetricCard
                  key={card.label}
                  amountCents={pixPaidMetrics.pixPaidAmountCents}
                  installmentCount={pixPaidInstallmentCount}
                  scopeKey={dashboardScopeKey}
                />
              ) : card.label === "Acordado" ? (
                <DashboardAgreedMetricCard
                  key={card.label}
                  amountCents={metrics?.totalAgreedAmountCents ?? 0}
                  installmentCount={metrics?.agreed ?? 0}
                  memberCount={metrics?.agreedAssociateCount ?? 0}
                  scopeKey={dashboardScopeKey}
                />
              ) : ["Pagos", "Valor pago"].includes(card.label) ? (
                <DashboardMetricCard
                  key={card.label}
                  label={card.label}
                  value={card.value}
                  numericValue={card.label === "Pagos" ? metrics?.paid ?? 0 : metrics?.totalPaidAmountCents ?? 0}
                  kind={card.label === "Pagos" ? "count" : "currency"}
                  icon={card.label === "Pagos" ? "paid" : "paidValue"}
                  detailEndpoint={card.label === "Pagos" ? `/api/dashboard/paid-details?campaignIds=${encodeURIComponent(selectedCampaignIds.join(","))}&batchIds=${encodeURIComponent(selectedBatchIds.join(","))}` : undefined}
                  scopeKey={dashboardScopeKey}
                  analyticsHref={card.label === "Valor pago"
                    ? "/visao-analitica?" + new URLSearchParams([
                        ...selectedCampaignIds.map((id) => ["campaign", id]),
                        ...selectedBatchIds.map((id) => ["batch", id])
                      ]).toString() : undefined}
                  valueClassName={card.label === "Valor pago" ? "text-brand " : undefined}
                />
              ) : card.label === "Erros" ? (
                <Link
                  key={card.label}
                  href={membersErrorHref}
                  className="group flex min-h-[112px] items-center gap-4 rounded-2xl border border-subtle bg-surface-primary p-4 shadow-[0_5px_22px_rgba(31,49,85,0.045)] transition hover:border-[#FF5B5B]/70 hover:bg-[#fff7f7]    "
                >
                  <span className={`inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border transition group-hover:shadow-[0_0_18px_rgba(255,91,91,0.22)] ${metricIconClass(card.label)}`}><MetricIcon label={card.label} /></span>
                  <div className="min-w-0"><p className="text-[13px] leading-4 text-secondary ">{card.label}</p><div className="mt-1 text-2xl font-semibold leading-tight text-primary "><AnimatedNumber value={card.value} /></div></div>
                </Link>
              ) : (
                <article
                  key={card.label}
                  className="group flex min-h-[112px] items-center gap-4 rounded-2xl border border-subtle bg-surface-primary p-4 shadow-[0_5px_22px_rgba(31,49,85,0.045)] transition hover:border-brand/70 hover:bg-surface-hover     "
                >
                  <span className={`inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border transition group-hover:shadow-[0_0_18px_rgba(0,229,195,0.2)] ${metricIconClass(card.label)}`}><MetricIcon label={card.label} /></span>
                  <div className="min-w-0"><p className="text-[13px] leading-4 text-secondary ">{card.label}</p><div className={`mt-1 text-2xl font-semibold leading-tight tracking-tight ${card.label === "Valor pago" ? "text-brand " : card.label === "Valor pendente" ? "text-[#d94352] dark:text-rose-400" : "text-primary "}`}><AnimatedNumber value={card.value} /></div></div>
                </article>
              )
            ))}
          </div>

          {metrics ? (
            <DashboardDonutCharts
              paid={metrics.paid}
              unpaid={metrics.unpaid}
              paidAmountCents={metrics.totalPaidAmountCents}
              pendingAmountCents={metrics.totalPendingAmountCents}
              utilizationPercentage={metrics.utilizationPercentage}
              receiptStatuses={receiptStatuses}
              historyScope={`campaigns:${selectedCampaignIds.slice().sort().join(",") || "all"}|batches:${selectedBatchIds.slice().sort().join(",") || "all"}`}
            />
          ) : null}
        </section>
      )}
      <PortfolioEvolutionPanel compact scope={{ campaigns: selectedCampaignIds, batches: selectedBatchIds, plan: "all" }} days={30} />
    </PageSurface>
  );
}
