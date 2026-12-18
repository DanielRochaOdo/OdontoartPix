"use client";

import { AnimatedNumber } from "@/components/animated-number";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { AssociadosProcessingPanel } from "@/components/associados-processing-panel";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AssociadosFilterOptions, AssociadosFilters, AssociadosPage } from "@/lib/associados-paginated";
import { emitMetricsSync } from "@/lib/metrics-sync";
import { useAutomaticSyncLock, AUTOMATIC_SYNC_LOCK_TOOLTIP } from "@/components/automatic-sync-lock-provider";
import {
  isPaidWithPending,
  matchesPaidPendingFilter,
  normalizePaidPendingFilter
} from "@/lib/paid-pending";
import {
  INSTALLMENT_NOT_FOUND_LABEL,
  isMissingTargetInstallmentError
} from "@/lib/processing-errors";
import {
  getFilteredErrorReplaySnapshot,
  getProcessingActiveSnapshot,
  subscribeProcessingRealtime
} from "@/lib/processing-realtime";

type Row = {
  id: string;
  campaignId: string;
  batchId: string;
  name: string;
  cpf: string;
  associatedCode: string;
  installment: string;
  installmentType: string;
  dueDate: string;
  campaign: string;
  batch: string;
  status: string;
  payment: string;
  receiptDescription: string;
  paymentDate: string;
  amount: number;
  paidAmount: number | null;
  pending: number;
  paidWithPending: boolean;
  missingInstallment: boolean;
};

type SortKey =
  | "name"
  | "associatedCode"
  | "installment"
  | "dueDate"
  | "campaign"
  | "batch"
  | "status"
  | "payment"
  | "pending";

type BulkErrorReprocessProgress = {
  requestId: string;
  requestedCount: number;
  batchCount: number;
  campaignCount: number;
  status: "queued" | "running" | "completed";
  active: boolean;
  queuedCount: number;
  processingCount: number;
  attemptedCount: number;
  completedCount: number;
  resolvedCount: number;
  failedCount: number;
};

type MultiSelectOption = {
  value: string;
  label: string;
};

const PAGE_SIZE = 50;

const STATUS_LABELS: Record<string, string> = {
  pending: "Pendente",
  aguardando: "Aguardando",
  processing: "Processando",
  completed: "Concluido",
  error: "Erro",
  failed: "Falhou",
  retrying: "Tentando novamente"
};

const PAYMENT_LABELS: Record<string, string> = {
  paid: "Pago",
  unpaid: "Nao pago",
  agreed: "Acordado",
  excluded: "Excluída",
  pending: "Pendente"
};

const INSTALLMENT_TYPE_LABELS: Record<string, string> = {
  clinico: "Clínico",
  orto: "Orto"
};

function normalizePayment(value: string) {
  const normalized = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");

  if (normalized === "paid" || normalized === "pago") return "paid";
  if (["unpaid", "nao pago", "nao pagos", "not paid"].includes(normalized)) return "unpaid";
  if (normalized === "agreed" || normalized === "acordado") return "agreed";
  if (normalized === "excluded" || normalized === "excluida") return "excluded";
  if (normalized === "pending" || normalized === "pendente") return "pending";
  return normalized || "-";
}

function normalizeStatus(value: string) {
  const normalized = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");

  const aliases: Record<string, string> = {
    pendente: "pending",
    pending: "pending",
    processando: "processing",
    processing: "processing",
    concluido: "completed",
    completed: "completed",
    erro: "error",
    error: "error",
    falhou: "failed",
    failed: "failed",
    retry: "retrying",
    retrying: "retrying"
  };

  return aliases[normalized] ?? (normalized || "-");
}

function statusLabel(value: string) {
  return STATUS_LABELS[normalizeStatus(value)] ?? value;
}

function paymentLabel(value: string) {
  return PAYMENT_LABELS[normalizePayment(value)] ?? value;
}

function installmentTypeLabel(value: string | null | undefined) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return INSTALLMENT_TYPE_LABELS[normalized] ?? "-";
}

function normalizeSearchText(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("pt-BR");
}

function dateKey(value: string) {
  const normalized = value.trim();
  const brazilian = normalized.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (brazilian) {
    return `${brazilian[3]}-${brazilian[2].padStart(2, "0")}-${brazilian[1].padStart(2, "0")}`;
  }

  const excelDate = normalized.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  if (excelDate) {
    return `20${excelDate[3]}-${excelDate[1].padStart(2, "0")}-${excelDate[2].padStart(2, "0")}`;
  }

  const iso = normalized.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? iso[0] : "";
}

function formatDate(value: string) {
  const key = dateKey(value);
  const match = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value.trim();
}

function formatMoney(cents: number | null) {
  if (cents == null) return "-";
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL"
  }).format(cents / 100);
}

function statusBadgeClass(status: string) {
  if (status === "completed") return "border-success bg-success-soft text-success";
  if (status === "error" || status === "failed") return "border-danger bg-danger-soft text-danger";
  if (status === "processing") return "border-info bg-info-soft text-info";
  return "border-warning bg-warning-soft text-warning";
}

function paymentBadgeClass(payment: string, paidWithPending: boolean) {
  if (paidWithPending) return "border-warning bg-warning-soft text-warning";
  if (payment === "paid") return "border-success bg-success-soft text-success";
  if (payment === "unpaid") return "border-danger bg-danger-soft text-danger";
  return "border-default bg-surface-tertiary text-secondary";
}

function uniqueValues(values: string[]) {
  return [...new Set(values.filter((value) => value && value !== "all"))];
}

function UserIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="8" r="3.2" />
      <path d="M5.5 19c1.4-3 3.6-4.5 6.5-4.5s5.1 1.5 6.5 4.5" strokeLinecap="round" />
    </svg>
  );
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
      <circle cx="12" cy="12" r="2.5" />
    </svg>
  );
}

function Field({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="text-[11px] font-medium uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 min-w-0 break-words text-sm font-medium text-primary">{children}</div>
    </div>
  );
}

function MultiSelectFilter({
  label,
  values,
  options,
  onChange,
  onOpen,
  loadingOptions = false,
  searchable = false,
  className = ""
}: {
  label: string;
  values: string[];
  options: MultiSelectOption[];
  onChange: (values: string[]) => void;
  onOpen?: () => void;
  loadingOptions?: boolean;
  searchable?: boolean;
  className?: string;
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const normalizedSearchQuery = normalizeSearchText(searchQuery);
  const visibleOptions = normalizedSearchQuery
    ? options.filter((option) => normalizeSearchText(option.label).includes(normalizedSearchQuery))
    : options;
  const visibleValues = visibleOptions.map((option) => option.value);
  const allVisibleSelected =
    visibleValues.length > 0 && visibleValues.every((value) => values.includes(value));
  const selectedLabels = options
    .filter((option) => values.includes(option.value))
    .map((option) => option.label);
  const summary =
    selectedLabels.length === 0
      ? `Todos: ${label}`
      : selectedLabels.length <= 2
        ? `${label}: ${selectedLabels.join(", ")}`
        : `${label}: ${selectedLabels.length} selecionados`;

  function toggle(value: string) {
    onChange(values.includes(value) ? values.filter((item) => item !== value) : [...values, value]);
  }

  function toggleVisibleOptions() {
    const visibleSet = new Set(visibleValues);
    if (allVisibleSelected) {
      onChange(values.filter((value) => !visibleSet.has(value)));
      return;
    }
    onChange(uniqueValues([...values, ...visibleValues]));
  }

  return (
    <details
      className={`group relative ${className}`}
      onToggle={(event) => {
        if (!event.currentTarget.open) setSearchQuery("");
        else onOpen?.();
      }}
    >
      <summary className="flex min-h-[42px] cursor-pointer list-none items-center justify-between gap-2 rounded-lg border border-default bg-surface-secondary px-3 py-2.5 text-sm text-primary outline-none transition hover:bg-surface-hover focus:border-focus focus:ring-2 focus:ring-brand">
        <span className="truncate">{summary}</span>
        <span className="shrink-0 text-muted transition group-open:rotate-180">▾</span>
      </summary>
      <div className="absolute left-0 top-full z-50 mt-2 w-full min-w-[230px] rounded-xl border border-default bg-surface-elevated p-2 shadow-xl">
        {loadingOptions ? <p role="status" className="px-3 py-2 text-xs text-muted">Atualizando opções disponíveis...</p> : null}
        {searchable ? (
          <div className="mb-2 flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <svg
                viewBox="0 0 24 24"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="6" />
                <path d="m16 16 4 4" strokeLinecap="round" />
              </svg>
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Pesquisar..."
                aria-label={`Pesquisar ${label}`}
                className="w-full rounded-lg border border-default bg-surface-secondary py-2 pl-9 pr-2 text-sm text-primary outline-none transition placeholder:text-muted focus:border-focus focus:ring-2 focus:ring-brand"
              />
            </div>
            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-default bg-surface-secondary px-2.5 py-2 text-xs font-medium text-secondary transition hover:bg-surface-hover hover:text-primary">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleVisibleOptions}
                disabled={visibleValues.length === 0}
                aria-label={normalizedSearchQuery ? `Selecionar todos os resultados de ${label}` : `Selecionar todos de ${label}`}
                className="h-4 w-4 rounded border-default"
              />
              <span>Todos</span>
            </label>
          </div>
        ) : null}
        {values.length > 0 ? (
          <button
            type="button"
            onClick={() => onChange([])}
            className="mb-1 w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-brand hover:bg-surface-hover"
          >
            Limpar seleção
          </button>
        ) : null}
        <div className="max-h-60 overflow-auto">
          {options.length === 0 ? (
            <div className="px-3 py-2 text-xs text-muted">Nenhuma opção disponível.</div>
          ) : visibleOptions.length === 0 ? (
            <div className="px-3 py-2 text-xs text-muted">Nenhuma opção encontrada.</div>
          ) : (
            visibleOptions.map((option) => (
              <label
                key={option.value}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-secondary hover:bg-surface-hover hover:text-primary"
              >
                <input
                  type="checkbox"
                  checked={values.includes(option.value)}
                  onChange={() => toggle(option.value)}
                  className="h-4 w-4 rounded border-default"
                />
                <span className="min-w-0 break-words">{option.label}</span>
              </label>
            ))
          )}
        </div>
      </div>
    </details>
  );
}

function CardActions({ row }: { row: Row }) {
  const router = useRouter();
  const { automaticSyncEnabled } = useAutomaticSyncLock();
  const [busyAction, setBusyAction] = useState<"reprocess" | "delete" | null>(null);
  const busy = busyAction !== null;
  const terminal = ["paid", "agreed", "excluded"].includes(row.payment);

  async function reprocess() {
    if (automaticSyncEnabled || terminal) return;
    setBusyAction("reprocess");
    try {
      const response = await fetch(`/api/associados/${row.id}/reprocessar`, { method: "POST" });
      const payload = (await response.json().catch(() => null)) as
        | { error?: { message?: string }; message?: string }
        | null;

      if (!response.ok) {
        window.alert(payload?.error?.message ?? payload?.message ?? "Nao foi possivel reprocessar o associado.");
        return;
      }

      emitMetricsSync();
      router.refresh();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Falha de comunicacao ao reprocessar o associado.");
    } finally {
      setBusyAction(null);
    }
  }

  async function remove() {
    if (!row.missingInstallment) return;
    const confirmed = window.confirm(
      "Excluir este registro com parcela não encontrada? O cadastro global do associado será preservado."
    );
    if (!confirmed) return;

    setBusyAction("delete");
    try {
      const response = await fetch(`/api/associados/${row.id}`, { method: "DELETE" });
      const payload = (await response.json().catch(() => null)) as
        | { error?: { message?: string }; message?: string }
        | null;

      if (!response.ok) {
        window.alert(payload?.error?.message ?? payload?.message ?? "Nao foi possivel excluir o registro.");
        return;
      }

      emitMetricsSync();
      router.refresh();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Falha de comunicacao ao excluir o registro.");
    } finally {
      setBusyAction(null);
    }
  }

  const actionClass =
    "inline-flex w-full items-center gap-2 rounded-lg border border-default bg-surface-secondary px-3 py-2 text-left text-xs font-medium text-secondary transition hover:bg-surface-hover hover:text-primary disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <div className="flex flex-wrap gap-2 border-t border-subtle pt-3 lg:flex-col lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
      <Link href={`/associados/${row.id}`} className={actionClass}>
        <EyeIcon />
        <span>Ver detalhes</span>
      </Link>
      <button type="button" onClick={reprocess} disabled={busy || automaticSyncEnabled || terminal} title={terminal ? "Parcela terminal: nao ha nova consulta ao ERP" : automaticSyncEnabled ? AUTOMATIC_SYNC_LOCK_TOOLTIP : "Reprocessar"} className={actionClass}>
        <svg viewBox="0 0 24 24" className={`h-4 w-4 ${busyAction === "reprocess" ? "animate-spin" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M20 11a8.1 8.1 0 0 0-14.8-4L3 10" />
          <path d="M3 4v6h6" />
          <path d="M4 13a8.1 8.1 0 0 0 14.8 4L21 14" />
          <path d="M21 20v-6h-6" />
        </svg>
        <span>{busyAction === "reprocess" ? "Reprocessando..." : "Reprocessar"}</span>
      </button>
      {row.missingInstallment ? (
        <button
          type="button"
          onClick={remove}
          disabled={busy}
          className="inline-flex w-full items-center gap-2 rounded-lg border border-danger bg-danger-soft px-3 py-2 text-left text-xs font-medium text-danger transition disabled:cursor-not-allowed disabled:opacity-50"
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M3 6h18" />
            <path d="M8 6V4h8v2" />
            <path d="M19 6l-1 14H6L5 6" />
            <path d="M10 11v5M14 11v5" />
          </svg>
          <span>{busyAction === "delete" ? "Excluindo..." : "Excluir"}</span>
        </button>
      ) : null}
    </div>
  );
}

export function AssociadosCardList({
  initialPage,
  filterOptions,
  initialFilters,
  canReprocessErrors = false
}: {
  initialPage: AssociadosPage;
  filterOptions: AssociadosFilterOptions;
  canReprocessErrors?: boolean;
  initialFilters?: {
    query?: string;
    code?: string;
    installment?: string;
    dueDateFrom?: string;
    dueDateTo?: string;
    paymentDateFrom?: string;
    paymentDateTo?: string;
    status?: string[];
    payment?: string[];
    paidPending?: string;
    receipt?: string[];
    campaign?: string[];
    batch?: string[];
  };
}) {
  const router = useRouter();
  const { automaticSyncEnabled } = useAutomaticSyncLock();
  const [pageData, setPageData] = useState(initialPage);
  const [availableOptions, setAvailableOptions] = useState(filterOptions);
  const [loadingFacet, setLoadingFacet] = useState<keyof AssociadosFilterOptions | null>(null);
  const facetControllers = useRef<Partial<Record<keyof AssociadosFilterOptions, AbortController>>>({});
  const members = pageData.rows;
  const lastInitialPage = useRef(initialPage);
  useEffect(() => {
    // router.refresh() renova os dados SSR; recarrega também os filtros atuais
    // sem substituir o resultado filtrado por uma página inicial sem filtros.
    if (lastInitialPage.current !== initialPage) {
      lastInitialPage.current = initialPage;
      setRefreshToken((value) => value + 1);
    }
  }, [initialPage]);
  const firstRequest = useRef(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  const [query, setQuery] = useState(initialFilters?.query ?? "");
  const [codeFilter, setCodeFilter] = useState(initialFilters?.code ?? "");
  const [installmentFilter, setInstallmentFilter] = useState(initialFilters?.installment ?? "");
  const [dueDateFrom, setDueDateFrom] = useState(initialFilters?.dueDateFrom ?? "");
  const [dueDateTo, setDueDateTo] = useState(initialFilters?.dueDateTo ?? "");
  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  const [paymentDateFrom, setPaymentDateFrom] = useState(initialFilters?.paymentDateFrom ?? "");
  const [paymentDateTo, setPaymentDateTo] = useState(initialFilters?.paymentDateTo ?? "");
  const [paymentDatePopoverOpen, setPaymentDatePopoverOpen] = useState(false);
  const [statusFilters, setStatusFilters] = useState<string[]>(() =>
    uniqueValues((initialFilters?.status ?? []).map(normalizeStatus))
  );
  const [paymentFilters, setPaymentFilters] = useState<string[]>(() =>
    uniqueValues((initialFilters?.payment ?? []).map(normalizePayment))
  );
  const [paidPendingFilter, setPaidPendingFilter] = useState(
    normalizePaidPendingFilter(initialFilters?.paidPending)
  );
  const [receiptFilters, setReceiptFilters] = useState<string[]>(() =>
    uniqueValues((initialFilters?.receipt ?? []).map((value) => value.trim()))
  );
  const [installmentTypeFilters, setInstallmentTypeFilters] = useState<string[]>([]);
  const [campaignFilters, setCampaignFilters] = useState<string[]>(() =>
    uniqueValues(initialFilters?.campaign ?? [])
  );
  const [batchFilters, setBatchFilters] = useState<string[]>(() =>
    uniqueValues(initialFilters?.batch ?? [])
  );
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [ascending, setAscending] = useState(true);
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [reprocessingSelected, setReprocessingSelected] = useState(false);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [selectionWatchActive, setSelectionWatchActive] = useState(false);
  const [reprocessingErrors, setReprocessingErrors] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<BulkErrorReprocessProgress | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);

  const rows = useMemo<Row[]>(
    () =>
      members.map((item) => {
        const payment = normalizePayment(item.payment_status ?? "-");
        const pending = Number(item.total_pending_amount_cents ?? 0);
        const missingInstallment = isMissingTargetInstallmentError({
          processingStatus: item.processing_status,
          lastError: item.last_error
        });

        return {
          id: item.id,
          campaignId: String(item.campaign_id ?? "").trim(),
          batchId: String(item.batch_id ?? "").trim(),
          name: item.member?.name ?? "Sem nome",
          cpf: item.member?.cpf ?? "",
          associatedCode: String(item.member?.external_user_code ?? "").trim(),
          installment: String(item.target_installment_id ?? "").trim(),
          installmentType: installmentTypeLabel(item.installment_type),
          dueDate: formatDate(item.due_date_text ?? ""),
          campaign: item.campaign?.name ?? "-",
          batch: item.batch?.name ?? "-",
          status: normalizeStatus(item.processing_status),
          payment,
          receiptDescription:
            payment === "agreed"
              ? "-"
              : String(item.payment_description ?? "").trim() || "-",
          paymentDate: formatDate(item.payment_date_text ?? "") || "-",
          amount: Number(item.installment_amount_cents ?? 0),
          paidAmount: item.payment_amount_cents == null ? null : Number(item.payment_amount_cents),
          pending,
          paidWithPending: isPaidWithPending(payment, pending),
          missingInstallment
        };
      }),
    [members]
  );

  // Os menus recebem opções do conjunto completo, não apenas da página de 50.
  const options = useMemo(() => ({
    status: [...new Set(availableOptions.status.map((item) => normalizeStatus(item.value)))].sort(),
    payment: [...new Set(availableOptions.payment.map((item) => normalizePayment(item.value)))].sort(),
    receipt: availableOptions.receipt.map((item) => item.value),
    installmentType: availableOptions.installmentType.map((item) => item.value).filter((value) => value !== "-"),
    campaign: availableOptions.campaign.map((item): [string, string] => [item.value, item.label]),
    batch: availableOptions.batch.map((item): [string, string] => [item.value, item.label])
  }), [availableOptions]);

  const currentFilters = useMemo<AssociadosFilters>(() => ({
    query, code: codeFilter, installment: installmentFilter,
    dueDateFrom, dueDateTo, paymentDateFrom, paymentDateTo,
    status: statusFilters, payment: paymentFilters, paidPending: paidPendingFilter,
    receipt: receiptFilters, installmentType: installmentTypeFilters,
    campaign: campaignFilters, batch: batchFilters
  }), [query, codeFilter, installmentFilter, dueDateFrom, dueDateTo,
    paymentDateFrom, paymentDateTo, statusFilters, paymentFilters, paidPendingFilter,
    receiptFilters, installmentTypeFilters, campaignFilters, batchFilters]);

  const filteredRows = rows;
  const pageCount = Math.max(1, Math.ceil(pageData.filteredCount / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const paginatedRows = pageError || loading ? [] : filteredRows;
  const allFilteredSelected = !loading && pageData.filteredCount > 0 && selectedIds.size === pageData.filteredCount;
  const selectedCount = selectedIds.size;
  const canShowErrorReprocess =
    canReprocessErrors &&
    statusFilters.length === 1 &&
    statusFilters[0] === "error" &&
    pageData.filteredCount > 0 && !pageError && !loading;

  const previousFilters = useRef(JSON.stringify(currentFilters));
  useEffect(() => {
    const filtersKey = JSON.stringify(currentFilters);
    if (previousFilters.current !== filtersKey) {
      setSelectedIds(new Set());
      previousFilters.current = filtersKey;
    }
    if (firstRequest.current) {
      firstRequest.current = false;
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setPageError(false);
    const timeout = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/associados/lista", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filters: currentFilters, page, sort: sortKey, ascending }),
          signal: controller.signal
        });
        const payload = await response.json();
        if (!response.ok || !payload?.success) throw new Error(payload?.error?.message ?? "Falha ao consultar a lista.");
        if (!controller.signal.aborted) {
          setPageData(payload.data as AssociadosPage);
          setPageError(false);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setPageError(true);
          setSelectionError(error instanceof Error ? error.message : "Não foi possível atualizar os associados.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 200);
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [currentFilters, page, sortKey, ascending, refreshToken]);

  const completionPercentage = bulkProgress
    ? bulkProgress.requestedCount === 0
      ? 100
      : Math.min(100, (bulkProgress.completedCount / bulkProgress.requestedCount) * 100)
    : 0;

  useEffect(() => {
    const requestId = bulkProgress?.requestId ?? null;
    if (!requestId || !bulkProgress?.active) return;

    let cancelled = false;
    let loading = false;

    async function loadProgress() {
      if (loading || document.visibilityState !== "visible") return;
      loading = true;
      try {
        const data = await getFilteredErrorReplaySnapshot(requestId);
        if (cancelled || !data) return;
        setBulkProgress(data);
        if (!data.active) {
          emitMetricsSync();
          router.refresh();
        }
      } catch {
        // Observabilidade nao deve interromper a tela.
      } finally {
        loading = false;
      }
    }

    const stopRealtime = subscribeProcessingRealtime(() => void loadProgress());
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void loadProgress();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    void loadProgress();

    return () => {
      cancelled = true;
      stopRealtime();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [bulkProgress?.active, bulkProgress?.requestId, router]);

  useEffect(() => {
    if (!selectionWatchActive) return;

    let cancelled = false;
    let loading = false;

    async function refreshSelectedProcessing() {
      if (loading || document.visibilityState !== "visible") return;
      loading = true;
      try {
        const active = await getProcessingActiveSnapshot();
        if (cancelled) return;
        emitMetricsSync();
        router.refresh();
        if (!active?.active || Number(active.scopes?.member ?? 0) === 0) {
          setSelectionWatchActive(false);
          setSelectionNotice((current) => current ?? "Reconciliação dos selecionados concluída.");
        }
      } catch {
        // O realtime e complementar; a fila continua processando mesmo sem observabilidade.
      } finally {
        loading = false;
      }
    }

    const stopRealtime = subscribeProcessingRealtime(() => void refreshSelectedProcessing());
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshSelectedProcessing();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    void refreshSelectedProcessing();

    return () => {
      cancelled = true;
      stopRealtime();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [router, selectionWatchActive]);

  // Opções completas já estão disponíveis no SSR. Ao abrir um filtro com
  // outros critérios ativos, atualizamos somente a faceta solicitada.
  // Isso impede que seis agregações pesadas atrasem a lista de associados.
  function refreshFacetOptions(facet: keyof AssociadosFilterOptions) {
    const otherFilterActive = Object.entries(currentFilters).some(([key, value]) => {
      if (key === facet) return false;
      if (Array.isArray(value)) return value.length > 0;
      return key === "paidPending" ? value !== "all" : Boolean(String(value ?? "").trim());
    });
    // A faceta ignora sua própria seleção: sem outros critérios, o catálogo
    // inicial já contém todas as escolhas corretas e não precisa consultar SQL.
    if (!otherFilterActive) {
      setAvailableOptions((previous) => ({ ...previous, [facet]: filterOptions[facet] }));
      return;
    }
    facetControllers.current[facet]?.abort();
    const controller = new AbortController();
    facetControllers.current[facet] = controller;
    setLoadingFacet(facet);
    void (async () => {
      try {
        const response = await fetch("/api/associados/opcoes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filters: currentFilters, facet }),
          signal: controller.signal
        });
        const payload = await response.json();
        if (!response.ok || !payload?.success) throw new Error("Falha ao atualizar opções.");
        if (controller.signal.aborted) return;
        const selected: Record<keyof AssociadosFilterOptions, string[]> = {
          status: statusFilters, payment: paymentFilters, receipt: receiptFilters,
          installmentType: installmentTypeFilters, campaign: campaignFilters, batch: batchFilters
        };
        const rows = payload.data?.options as MultiSelectOption[] | undefined;
        if (!Array.isArray(rows)) throw new Error("Resposta de opções inválida.");
        setAvailableOptions((previous) => {
          const merged = [...rows];
          for (const value of selected[facet]) {
            if (merged.some((item) => item.value === value)) continue;
            const known = previous[facet].find((item) => item.value === value) ??
              filterOptions[facet].find((item) => item.value === value);
            if (known) merged.push(known);
          }
          return { ...previous, [facet]: merged };
        });
      } catch {
        // As opções já carregadas continuam utilizáveis; não invalidar a lista.
      } finally {
        if (facetControllers.current[facet] === controller) {
          delete facetControllers.current[facet];
          setLoadingFacet(null);
        }
      }
    })();
  }

  // Cancelar leituras antigas quando outro critério passa a valer.
  useEffect(() => {
    return () => {
      for (const controller of Object.values(facetControllers.current)) controller?.abort();
      facetControllers.current = {};
    };
  }, [currentFilters]);

  function updateMultiFilter(
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    values: string[]
  ) {
    setter(uniqueValues(values));
    setPage(1);
  }

  function clearAllFilters() {
    setQuery("");
    setCodeFilter("");
    setInstallmentFilter("");
    setDueDateFrom("");
    setDueDateTo("");
    setDatePopoverOpen(false);
    setPaymentDateFrom("");
    setPaymentDateTo("");
    setPaymentDatePopoverOpen(false);
    setStatusFilters([]);
    setPaymentFilters([]);
    setPaidPendingFilter("all");
    setReceiptFilters([]);
    setInstallmentTypeFilters([]);
    setCampaignFilters([]);
    setBatchFilters([]);
    setAvailableOptions(filterOptions);
    setSelectedIds(new Set());
    setSelectionNotice(null);
    setSelectionError(null);
    setSortKey("name");
    setAscending(true);
    setPage(1);
    router.replace("/associados");
  }

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function idsFromFullFilter() {
    // IDs de todas as páginas, não apenas das 50 parcelas presentes no navegador.
    const response = await fetch("/api/associados/ids-filtrados", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filters: currentFilters })
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.success) {
      throw new Error(payload?.error?.message ?? "Não foi possível consultar a seleção completa.");
    }
    return payload.data.memberIds as string[];
  }

  async function toggleAllFiltered() {
    if (loading || pageError || selectingAll) return;
    if (allFilteredSelected) {
      setSelectedIds(new Set());
      return;
    }
    setSelectingAll(true);
    setSelectionError(null);
    try {
      const allIds = await idsFromFullFilter();
      setSelectedIds(new Set(allIds));
    } catch (error) {
      setSelectionError(error instanceof Error ? error.message : "Não foi possível selecionar todos os registros.");
    } finally {
      setSelectingAll(false);
    }
  }

  async function exportFilteredRows() {
    if (pageData.filteredCount === 0 || loading || pageError || exporting) return;
    setExporting(true);
    setSelectionError(null);
    try {
      const response = await fetch("/api/associados/exportar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filters: currentFilters, sort: sortKey, ascending })
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error?.message ?? "Não foi possível exportar os associados.");
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = "associados-filtrados-" + new Date().toISOString().slice(0, 10) + ".xlsx";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (error) {
      setSelectionError(error instanceof Error ? error.message : "Não foi possível exportar.");
    } finally {
      setExporting(false);
    }
  }

  async function reprocessSelected() {
    const memberIds = [...selectedIds];
    if (automaticSyncEnabled || memberIds.length === 0 || reprocessingSelected) return;

    setReprocessingSelected(true);
    setSelectionError(null);
    setSelectionNotice(null);

    try {
      const response = await fetch("/api/associados/reprocessar-selecionados", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberIds })
      });
      const payload = await response.json().catch(() => null);

      if (!response.ok || !payload?.success) {
        throw new Error(payload?.error?.message ?? payload?.message ?? "Nao foi possivel iniciar a reconciliacao selecionada.");
      }

      const queuedCount = Number(payload.data?.queuedCount ?? memberIds.length);
      const missingTargetCount = Number(payload.data?.missingTargetCount ?? 0);
      setSelectionNotice(
        missingTargetCount > 0
          ? `${queuedCount} associado(s) enviados para reconciliação; ${missingTargetCount} sem parcela alvo foram ignorados.`
          : `${queuedCount} associado(s) enviados para reconciliação manual.`
      );
      setSelectedIds(new Set());
      setSelectionWatchActive(true);
      emitMetricsSync();
      router.refresh();
    } catch (error) {
      setSelectionError(
        error instanceof Error ? error.message : "Nao foi possivel iniciar a reconciliacao selecionada."
      );
    } finally {
      setReprocessingSelected(false);
    }
  }

  async function reprocessFilteredErrors() {
    if (automaticSyncEnabled || !canShowErrorReprocess || bulkProgress?.active) return;

    setReprocessingErrors(true);
    setBulkError(null);

    try {
      const memberIds = await idsFromFullFilter();
      if (memberIds.length === 0) throw new Error("Nenhum registro corresponde aos filtros atuais.");
      const response = await fetch("/api/associados/reprocessar-erros-filtrados", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberIds })
      });
      const payload = await response.json().catch(() => null);

      if (!response.ok || !payload?.success || !payload.data?.requestId) {
        throw new Error(payload?.message ?? "Nao foi possivel iniciar o reprocessamento filtrado.");
      }

      const requestedCount = Number(payload.data.requestedCount ?? memberIds.length);
      setBulkProgress({
        requestId: String(payload.data.requestId),
        requestedCount,
        batchCount: Number(payload.data.batchCount ?? 0),
        campaignCount: Number(payload.data.campaignCount ?? 0),
        status: "queued",
        active: true,
        queuedCount: requestedCount,
        processingCount: 0,
        attemptedCount: 0,
        completedCount: 0,
        resolvedCount: 0,
        failedCount: 0
      });
      emitMetricsSync();
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : "Nao foi possivel iniciar o reprocessamento filtrado.");
    } finally {
      setReprocessingErrors(false);
    }
  }

  const dateLabel =
    dueDateFrom && dueDateTo
      ? dueDateFrom === dueDateTo
        ? formatDate(dueDateFrom)
        : `${formatDate(dueDateFrom)} - ${formatDate(dueDateTo)}`
      : dueDateFrom
        ? `A partir de ${formatDate(dueDateFrom)}`
        : dueDateTo
          ? `Ate ${formatDate(dueDateTo)}`
          : "Todos os vencimentos";

  const paymentDateLabel =
    paymentDateFrom && paymentDateTo
      ? paymentDateFrom === paymentDateTo
        ? formatDate(paymentDateFrom)
        : `${formatDate(paymentDateFrom)} - ${formatDate(paymentDateTo)}`
      : paymentDateFrom
        ? `A partir de ${formatDate(paymentDateFrom)}`
        : paymentDateTo
          ? `Ate ${formatDate(paymentDateTo)}`
          : "Todas as datas";

  const controlClass =
    "min-w-0 rounded-lg border border-default bg-surface-secondary px-3 py-2.5 text-sm text-primary outline-none transition focus:border-focus focus:ring-2 focus:ring-brand";

  return (
    <>
      <div className="mb-3 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] lg:items-start xl:grid-cols-[minmax(0,1fr)_minmax(0,1.55fr)]">
        <PageHeader
          eyebrow="Cadastros"
          title="Associados"
          description="Consulte CodigoAssociadoEmpresa, parcela, CPF, campanha, lote, status e pendencias. Use os filtros para localizar os registros e ordenar a listagem."
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Resumo financeiro dos associados filtrados" aria-live="polite">
          {([
            { label: "Valor total", value: pageData.financialSummary?.totalAmountCents, color: "text-primary" },
            { label: "Valor pago", value: pageData.financialSummary?.paidAmountCents, color: "text-success" },
            { label: "Valor pendente", value: pageData.financialSummary?.pendingAmountCents, color: "text-warning" }
          ] as const).map((card) => (
            <div key={card.label} className="min-w-0 rounded-xl border border-default bg-surface-primary p-4 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-secondary">{card.label}</p>
              <p className={`mt-3 break-words text-xl font-bold tabular-nums ${card.color}`}>
                {pageError ? "—" : loading ? "Atualizando..." : formatMoney(card.value ?? 0)}
              </p>
              <p className="mt-2 text-[11px] text-muted">
                {pageError ? "Não foi possível atualizar" : loading ? "Atualizando..." : "Conforme os filtros"}
              </p>
            </div>
          ))}
        </div>
      </div>
      <AssociadosProcessingPanel />
      <div className="mt-6">
      {selectionError ? (
        <div className="mb-4 rounded-xl border border-danger bg-danger-soft px-4 py-3 text-sm text-danger">
          {selectionError}
        </div>
      ) : null}
      {selectionNotice ? (
        <div className="mb-4 rounded-xl border border-info bg-info-soft px-4 py-3 text-sm text-info">
          {selectionNotice}
          {selectionWatchActive ? " A tela será atualizada conforme o worker concluir os jobs." : ""}
        </div>
      ) : null}
      {bulkError ? (
        <div className="mb-4 rounded-xl border border-danger bg-danger-soft px-4 py-3 text-sm text-danger">
          {bulkError}
        </div>
      ) : null}

      {bulkProgress ? (
        <div className="mb-4 rounded-xl border border-warning bg-warning-soft p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-primary">Reprocessamento do snapshot de erros</p>
              <p className="mt-1 text-xs text-secondary">
                <AnimatedNumber value={bulkProgress.completedCount} /> de <AnimatedNumber value={bulkProgress.requestedCount} /> concluidos · <AnimatedNumber value={bulkProgress.attemptedCount} /> tentados.
              </p>
            </div>
            <div className="text-right text-xs text-secondary">
              <div>Aguardando: <AnimatedNumber value={bulkProgress.queuedCount} /></div>
              <div>Reprocessando: <AnimatedNumber value={bulkProgress.processingCount} /></div>
            </div>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-tertiary">
            <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${completionPercentage}%` }} />
          </div>
        </div>
      ) : null}

      <section className="rounded-2xl border border-default bg-surface-primary p-4 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-secondary">
            {campaignFilters.length > 0 || batchFilters.length > 0
              ? "Filtros aplicados. Dentro de cada filtro, várias opções podem ser combinadas."
              : "Use os filtros para localizar associados e selecione os registros que deseja reconciliar."}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={reprocessSelected}
              title={automaticSyncEnabled ? AUTOMATIC_SYNC_LOCK_TOOLTIP : undefined}
              disabled={automaticSyncEnabled || loading || pageError || selectedCount === 0 || reprocessingSelected}
              className="rounded-lg border border-brand bg-brand-soft px-3 py-2 text-sm font-semibold text-brand transition hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {reprocessingSelected ? "Enviando..." : `Reprocessar selecionados (${selectedCount})`}
            </button>
            {canShowErrorReprocess || bulkProgress?.active ? (
              <button
                type="button"
                onClick={() => void reprocessFilteredErrors()}
                title={automaticSyncEnabled ? AUTOMATIC_SYNC_LOCK_TOOLTIP : undefined}
                disabled={automaticSyncEnabled || loading || pageError || reprocessingErrors || bulkProgress?.active || !canShowErrorReprocess}
                className="rounded-lg border border-warning bg-warning-soft px-3 py-2 text-sm font-medium text-warning disabled:cursor-not-allowed disabled:opacity-50"
              >
                {reprocessingErrors ? "Criando snapshot..." : bulkProgress?.active ? "Reprocessando..." : "Reprocessar erros"}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void exportFilteredRows()}
              disabled={loading || pageError || exporting || pageData.filteredCount === 0}
              className="rounded-lg border border-brand bg-brand-soft px-3 py-2 text-sm font-semibold text-brand transition hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {exporting ? "Exportando..." : `Exportar XLSX (${pageData.filteredCount.toLocaleString("pt-BR")})`}
            </button>
            <button type="button" onClick={clearAllFilters} className="rounded-lg border border-default bg-surface-secondary px-3 py-2 text-sm font-medium text-secondary transition hover:bg-surface-hover hover:text-primary">
              Limpar
            </button>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-12">
          <input
            value={query}
            onChange={(event) => { setQuery(event.target.value); setPage(1); }}
            placeholder="Buscar em todas as colunas..."
            className={`${controlClass} xl:col-span-3`}
          />
          <input
            value={codeFilter}
            onChange={(event) => { setCodeFilter(event.target.value); setPage(1); }}
            placeholder="Filtrar por codigo"
            className={`${controlClass} xl:col-span-3`}
          />
          <input
            value={installmentFilter}
            onChange={(event) => { setInstallmentFilter(event.target.value); setPage(1); }}
            placeholder="Filtrar por parcela"
            className={`${controlClass} xl:col-span-3`}
          />
          <div className="relative xl:col-span-3">
            <button
              type="button"
              onClick={() => {
                setDatePopoverOpen((value) => !value);
                setPaymentDatePopoverOpen(false);
              }}
              className={`${controlClass} flex w-full items-center justify-between gap-2 text-left`}
              aria-expanded={datePopoverOpen}
            >
              <span className="truncate">Vencimento: {dateLabel}</span>
              <span className="text-muted">▾</span>
            </button>
            {datePopoverOpen ? (
              <div className="absolute left-0 top-full z-50 mt-2 w-full min-w-[300px] rounded-xl border border-default bg-surface-elevated p-3 shadow-xl">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-secondary">
                    De
                    <input
                      type="date"
                      value={dueDateFrom}
                      max={dueDateTo || undefined}
                      onChange={(event) => { setDueDateFrom(event.target.value); setPage(1); }}
                      className={`${controlClass} mt-1 w-full`}
                    />
                  </label>
                  <label className="text-xs text-secondary">
                    Ate
                    <input
                      type="date"
                      value={dueDateTo}
                      min={dueDateFrom || undefined}
                      onChange={(event) => { setDueDateTo(event.target.value); setPage(1); }}
                      className={`${controlClass} mt-1 w-full`}
                    />
                  </label>
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <button type="button" onClick={() => { setDueDateFrom(""); setDueDateTo(""); setPage(1); }} className="rounded-lg px-3 py-2 text-xs font-medium text-secondary hover:bg-surface-hover">Limpar</button>
                  <button type="button" onClick={() => setDatePopoverOpen(false)} className="rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-inverse">OK</button>
                </div>
              </div>
            ) : null}
          </div>
          <div className="relative xl:col-span-3">
            <button
              type="button"
              onClick={() => {
                setPaymentDatePopoverOpen((value) => !value);
                setDatePopoverOpen(false);
              }}
              className={`${controlClass} flex w-full items-center justify-between gap-2 text-left`}
              aria-expanded={paymentDatePopoverOpen}
            >
              <span className="truncate">Data de pagamento: {paymentDateLabel}</span>
              <span className="text-muted">▾</span>
            </button>
            {paymentDatePopoverOpen ? (
              <div className="absolute left-0 top-full z-50 mt-2 w-full min-w-[300px] rounded-xl border border-default bg-surface-elevated p-3 shadow-xl">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-secondary">
                    De
                    <input
                      type="date"
                      value={paymentDateFrom}
                      max={paymentDateTo || undefined}
                      onChange={(event) => { setPaymentDateFrom(event.target.value); setPage(1); }}
                      className={`${controlClass} mt-1 w-full`}
                    />
                  </label>
                  <label className="text-xs text-secondary">
                    Ate
                    <input
                      type="date"
                      value={paymentDateTo}
                      min={paymentDateFrom || undefined}
                      onChange={(event) => { setPaymentDateTo(event.target.value); setPage(1); }}
                      className={`${controlClass} mt-1 w-full`}
                    />
                  </label>
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <button type="button" onClick={() => { setPaymentDateFrom(""); setPaymentDateTo(""); setPage(1); }} className="rounded-lg px-3 py-2 text-xs font-medium text-secondary hover:bg-surface-hover">Limpar</button>
                  <button type="button" onClick={() => setPaymentDatePopoverOpen(false)} className="rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-inverse">OK</button>
                </div>
              </div>
            ) : null}
          </div>

          <MultiSelectFilter
            label="Status"
            onOpen={() => refreshFacetOptions("status")}
            loadingOptions={loadingFacet === "status"}
            values={statusFilters}
            onChange={(values) => updateMultiFilter(setStatusFilters, values.map(normalizeStatus))}
            options={options.status.map((value) => ({ value, label: statusLabel(value) }))}
            className="xl:col-span-3"
          />
          <MultiSelectFilter
            label="Pagamento"
            onOpen={() => refreshFacetOptions("payment")}
            loadingOptions={loadingFacet === "payment"}
            values={paymentFilters}
            onChange={(values) => updateMultiFilter(setPaymentFilters, values.map(normalizePayment))}
            options={options.payment.map((value) => ({ value, label: paymentLabel(value) }))}
            className="xl:col-span-3"
          />
          <MultiSelectFilter
            label="Tipo de Pagto"
            onOpen={() => refreshFacetOptions("receipt")}
            loadingOptions={loadingFacet === "receipt"}
            values={receiptFilters}
            onChange={(values) => updateMultiFilter(setReceiptFilters, values)}
            options={options.receipt.map((value) => ({ value, label: value }))}
            searchable
            className="xl:col-span-3"
          />
          <MultiSelectFilter
            label="Tipo Parcela"
            onOpen={() => refreshFacetOptions("installmentType")}
            loadingOptions={loadingFacet === "installmentType"}
            values={installmentTypeFilters}
            onChange={(values) => updateMultiFilter(setInstallmentTypeFilters, values)}
            options={options.installmentType.map((value) => ({ value, label: value }))}
            className="xl:col-span-3"
          />
          <MultiSelectFilter
            label="Campanha"
            onOpen={() => refreshFacetOptions("campaign")}
            loadingOptions={loadingFacet === "campaign"}
            values={campaignFilters}
            onChange={(values) => updateMultiFilter(setCampaignFilters, values)}
            options={options.campaign.map(([value, label]) => ({ value, label }))}
            searchable
            className="xl:col-span-3"
          />
          <MultiSelectFilter
            label="Lote"
            onOpen={() => refreshFacetOptions("batch")}
            loadingOptions={loadingFacet === "batch"}
            values={batchFilters}
            onChange={(values) => updateMultiFilter(setBatchFilters, values)}
            options={options.batch.map(([value, label]) => ({ value, label }))}
            searchable
            className="xl:col-span-3"
          />
          <select
            value={paidPendingFilter}
            onChange={(event) => { setPaidPendingFilter(normalizePaidPendingFilter(event.target.value)); setPage(1); }}
            className={`${controlClass} xl:col-span-3`}
            aria-label="Filtrar pago com pendência"
          >
            <option value="all">Pago com pendência?: Selecione</option>
            <option value="yes">Pago com pendência?: Sim</option>
            <option value="no">Pago com pendência?: Não</option>
          </select>
        </div>
      </section>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="text-sm text-secondary">
          <div>{pageError ? "Não foi possível atualizar a contagem." : loading ? "Aplicando filtros..." : `Exibindo ${pageData.filteredCount.toLocaleString("pt-BR")} de ${pageData.totalCount.toLocaleString("pt-BR")} associados.`}</div>
          <div className="mt-1 text-xs text-muted">{loading ? "Atualizando registros..." : `Pagina ${currentPage} de ${pageCount} · ${paginatedRows.length} registros nesta página (até ${PAGE_SIZE}).`}</div>
          {selectedCount > 0 ? <div className="mt-1 text-xs font-medium text-brand">{selectedCount} registro(s) selecionado(s).</div> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-secondary">
            <input
              type="checkbox"
              checked={allFilteredSelected}
              onChange={() => void toggleAllFiltered()}
              disabled={loading || pageError || selectingAll || pageData.filteredCount === 0}
              className="h-4 w-4 rounded border-default"
            />
            <span>{selectingAll ? "Selecionando..." : `Selecionar todos filtrados (${pageData.filteredCount.toLocaleString("pt-BR")})`}</span>
          </label>
          <label className="flex items-center gap-2 text-sm text-secondary">
            <span>Ordenar por</span>
            <select
              value={`${sortKey}:${ascending ? "asc" : "desc"}`}
              onChange={(event) => {
                const [nextKey, direction] = event.target.value.split(":") as [SortKey, "asc" | "desc"];
                setSortKey(nextKey);
                setAscending(direction === "asc");
                setPage(1);
              }}
              className="rounded-lg border border-default bg-surface-secondary px-3 py-2 text-sm text-primary"
            >
              <option value="name:asc">Nome (A - Z)</option>
              <option value="name:desc">Nome (Z - A)</option>
              <option value="associatedCode:asc">Codigo</option>
              <option value="installment:asc">Parcela</option>
              <option value="dueDate:asc">Vencimento</option>
              <option value="pending:desc">Maior pendencia</option>
              <option value="pending:asc">Menor pendencia</option>
            </select>
          </label>
        </div>
      </div>

      {pageError || (!loading && pageData.filteredCount === 0) ? (
        <div className="mt-4 rounded-xl border border-warning bg-warning-soft px-4 py-4 text-sm text-warning">
          Nenhum associado encontrado com os filtros aplicados.
        </div>
      ) : null}

      <div className="mt-3 space-y-2">
        {loading ? <div role="status" className="rounded-xl border border-default bg-surface-secondary p-5 text-sm text-secondary">Aplicando os filtros aos associados e aos totais financeiros...</div> : null}
        {paginatedRows.map((row) => (
          <article key={row.id} className={`rounded-xl border bg-surface-primary shadow-sm transition ${selectedIds.has(row.id) ? "border-brand" : "border-default hover:border-strong"}`}>
            <div className="grid gap-4 p-4 lg:grid-cols-[minmax(230px,1.2fr)_minmax(0,4.8fr)_minmax(150px,0.85fr)] lg:items-stretch">
              <div className="flex min-w-0 items-start gap-3 lg:border-r lg:border-subtle lg:pr-4">
                <input
                  type="checkbox"
                  checked={selectedIds.has(row.id)}
                  onChange={() => toggleSelected(row.id)}
                  aria-label={`Selecionar ${row.name}`}
                  className="mt-3 h-4 w-4 shrink-0 rounded border-default"
                />
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-brand bg-brand-soft text-brand">
                  <UserIcon />
                </div>
                <div className="min-w-0">
                  <Link
                    href={`/associados/${row.id}`}
                    className={`block break-words text-sm font-semibold leading-snug transition hover:underline ${row.paidWithPending ? "text-warning" : "text-primary"}`}
                  >
                    {row.name}
                  </Link>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <Field label="Codigo">{row.associatedCode || "-"}</Field>
                    <Field label="Parcela">{row.installment || "-"}</Field>
                  </div>
                </div>
              </div>

              <div className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3 xl:grid-cols-6">
                <Field label="Vencimento">{row.dueDate || "-"}</Field>
                <Field label="CPF">{row.cpf ? `***.***.***-${row.cpf.slice(-2)}` : "-"}</Field>
                <Field label="Campanha">{row.campaign}</Field>
                <Field label="Lote">{row.batch}</Field>
                <Field label="Status">
                  {row.missingInstallment ? (
                    <span className="inline-flex rounded-full border border-danger bg-danger-soft px-2.5 py-1 text-xs font-semibold text-danger">Erro — {INSTALLMENT_NOT_FOUND_LABEL}</span>
                  ) : (
                    <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${statusBadgeClass(row.status)}`}>{statusLabel(row.status)}</span>
                  )}
                </Field>
                <Field label="Pagamento">
                  <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${paymentBadgeClass(row.payment, row.paidWithPending)}`}>
                    {row.paidWithPending ? "Pago com pendência" : paymentLabel(row.payment)}
                  </span>
                </Field>
                <Field label="Tipo de Pagto">{row.receiptDescription}</Field>
                <Field label="Tipo Parcela">{row.installmentType}</Field>
                <Field label="Data de Pagamento">{row.paymentDate}</Field>
                <Field label="Valor">{formatMoney(row.amount)}</Field>
                <Field label="Valor Pago">
                  <span className={row.paidAmount != null && row.paidAmount > 0 ? "text-success" : ""}>{formatMoney(row.paidAmount)}</span>
                </Field>
                <Field label="Pendencia">
                  <span className={row.pending > 0 ? (row.paidWithPending ? "text-warning" : "text-danger") : "text-success"}>{formatMoney(row.pending)}</span>
                </Field>
              </div>

              <CardActions row={row} />
            </div>
          </article>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <button type="button" onClick={() => setPage(1)} disabled={loading || pageError || currentPage === 1} className="rounded-lg border border-default bg-surface-secondary px-3 py-2 text-sm text-secondary disabled:opacity-40">«</button>
        <button type="button" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={currentPage === 1} className="rounded-lg border border-default bg-surface-secondary px-3 py-2 text-sm text-secondary disabled:opacity-40">‹</button>
        <span className="rounded-lg border border-brand bg-brand-soft px-3 py-2 text-sm font-semibold text-brand">{currentPage}</span>
        <span className="px-1 text-sm text-muted">de {pageCount}</span>
        <button type="button" onClick={() => setPage((value) => Math.min(pageCount, value + 1))} disabled={loading || pageError || currentPage === pageCount} className="rounded-lg border border-default bg-surface-secondary px-3 py-2 text-sm text-secondary disabled:opacity-40">›</button>
        <button type="button" onClick={() => setPage(pageCount)} disabled={currentPage === pageCount} className="rounded-lg border border-default bg-surface-secondary px-3 py-2 text-sm text-secondary disabled:opacity-40">»</button>
      </div>
      </div>
    </>
  );
}
