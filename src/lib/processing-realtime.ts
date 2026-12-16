"use client";

import type { GeneralSyncRunDetail } from "@/lib/general-sync";
import { listenMetricsSync } from "@/lib/metrics-sync";

export type ProcessingActiveSnapshot = {
  active: boolean;
  jobCount: number;
  executableJobCount?: number;
  deferredJobCount?: number;
  campaignCount: number;
  batchCount: number;
  totalItems: number;
  processedItems: number;
  successItems: number;
  errorItems: number;
  // Canonical, currently-unpaid installments for the dashboard/global indicator.
  uniqueUnpaidProgress?: { processed: number; total: number } | null;
  origins?: { manual: number; dashboard: number; unknown: number };
  scopes?: { campaign: number; batch: number; member: number; dashboard: number };
  generalSync?: {
    id: string;
    status: string;
    triggerSource: "manual" | "scheduled";
    syncMode: "full_sync" | "scheduled_recheck" | "error_reprocess";
    currentBatchName: string | null;
    lastHeartbeatAt: string | null;
  } | null;
};

export type DashboardErrorReplaySnapshot = {
  runId?: string;
  requestId?: string | null;
  requestedAt?: string | null;
  requestedCount: number;
  queuedCount: number;
  processingCount: number;
  resolvedCount: number;
  failedCount: number;
  completedCount?: number;
  remainingCount?: number;
  activities: Array<{ id: string; type: string; label: string; createdAt: string }>;
};

export type FilteredErrorReplaySnapshot = {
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
  createdAt?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
};

type ApiEnvelope<T> = {
  success?: boolean;
  data?: T;
  error?: { code?: string; message?: string };
};

type ProcessingRealtimeListener = () => void;

const processingRealtimeListeners = new Set<ProcessingRealtimeListener>();
let processingRealtimeSource: EventSource | null = null;
let processingRealtimeHandler: (() => void) | null = null;

async function fetchSnapshot<T>(url: string, signal?: AbortSignal): Promise<T | null> {
  const response = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
    credentials: "same-origin",
    signal
  });

  const payload = (await response.json().catch(() => null)) as ApiEnvelope<T> | null;
  if (response.status === 404 && payload?.error?.code === "NOT_FOUND") return null;
  if (!response.ok || !payload?.success) {
    throw new Error(payload?.error?.message ?? `Resposta inválida ao atualizar o processamento (HTTP ${response.status}).`);
  }
  if (payload.data === undefined) throw new Error("Resposta de processamento sem dados.");
  return payload.data;
}

function dispatchProcessingRealtimeChange() {
  for (const listener of Array.from(processingRealtimeListeners)) {
    try {
      listener();
    } catch {
      // Um consumidor nao deve interromper os demais assinantes do realtime.
    }
  }
}

function closeProcessingRealtimeSource() {
  const source = processingRealtimeSource;
  const handler = processingRealtimeHandler;

  processingRealtimeSource = null;
  processingRealtimeHandler = null;

  if (!source) return;
  if (handler) {
    source.removeEventListener("ready", handler);
    source.removeEventListener("change", handler);
  }
  source.close();
}

function ensureProcessingRealtimeSource() {
  if (
    processingRealtimeSource ||
    processingRealtimeListeners.size === 0 ||
    typeof window === "undefined" ||
    typeof EventSource === "undefined"
  ) {
    return;
  }

  const source = new EventSource("/api/processing/events", { withCredentials: true });
  const handler = () => dispatchProcessingRealtimeChange();

  source.addEventListener("ready", handler);
  source.addEventListener("change", handler);

  processingRealtimeSource = source;
  processingRealtimeHandler = handler;
}

export function getProcessingActiveSnapshot(): Promise<ProcessingActiveSnapshot | null> {
  return fetchSnapshot<ProcessingActiveSnapshot>("/api/processing/active");
}

export function getFilteredErrorReplaySnapshot(
  requestId: string | null
): Promise<FilteredErrorReplaySnapshot | null> {
  if (!requestId) return Promise.resolve(null);
  return fetchSnapshot<FilteredErrorReplaySnapshot>(
    `/api/associados/reprocessar-erros-filtrados/${encodeURIComponent(requestId)}`
  );
}

export function subscribeProcessingRealtime(onChange: () => void) {
  if (typeof window === "undefined" || typeof EventSource === "undefined") {
    return () => undefined;
  }

  processingRealtimeListeners.add(onChange);
  ensureProcessingRealtimeSource();

  return () => {
    processingRealtimeListeners.delete(onChange);
    if (processingRealtimeListeners.size === 0) {
      closeProcessingRealtimeSource();
    }
  };
}

type ProgressListener<T> = (snapshot: T | null, error: string | null) => void;
type UnpaidProgress = NonNullable<ProcessingActiveSnapshot["uniqueUnpaidProgress"]>;
const MIN_REFRESH_MS = 1_000;
const RECHECK_MS = 10_000;

// Only the progress UI batches events. Other SSE consumers keep their own timing.
// One request at a time per URL and tab. A change during a read always queues
// another read, even if it is the last notification of the run.
function watchProgress<T>(options: {
  metrics?: boolean;
  recheck?: (snapshot: T | null) => boolean;
} = {}) {
  function start(url: string) {
    const listeners = new Set<ProgressListener<T>>();
    let request: AbortController | null = null;
    let timer: number | undefined;
    let nextStart = 0;
    let changed = false;

    function refresh() {
      if (changed || document.visibilityState !== "visible") return;
      changed = true;
      if (request) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(read, Math.max(0, nextStart - Date.now()));
    }

    async function read() {
      if (!listeners.size || document.visibilityState !== "visible") return;
      changed = false;
      nextStart = Date.now() + MIN_REFRESH_MS;
      const controller = new AbortController();
      request = controller;
      let snapshot: T | null = null;
      let error: string | null = null;
      try {
        snapshot = await fetchSnapshot<T>(url, controller.signal);
      } catch (cause) {
        error = cause instanceof Error ? cause.message : "Falha ao consultar o processamento.";
      }
      if (controller.signal.aborted) return;
      request = null;
      if (changed) {
        changed = false;
        refresh();
      } else if (error || options.recheck?.(snapshot)) {
        timer = window.setTimeout(refresh, RECHECK_MS);
      }
      for (const listener of listeners) listener(snapshot, error);
    }

    function stopReading() {
      window.clearTimeout(timer);
      request?.abort();
      request = null;
      changed = false;
    }

    function onVisibility() {
      stopReading();
      nextStart = 0;
      refresh();
    }

    const stopRealtime = subscribeProcessingRealtime(refresh);
    const stopMetrics = options.metrics ? listenMetricsSync(refresh) : null;
    document.addEventListener("visibilitychange", onVisibility);
    return {
      listeners,
      refresh,
      stop() {
        stopReading();
        stopRealtime();
        stopMetrics?.();
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }

  const scopes = new Map<string, ReturnType<typeof start>>();
  return (url: string, listener: ProgressListener<T>) => {
    const scope = scopes.get(url) ?? start(url);
    scopes.set(url, scope);
    scope.listeners.add(listener);
    scope.refresh();
    return () => {
      if (!scope.listeners.delete(listener)) return;
      if (!scope.listeners.size) {
        scope.stop();
        scopes.delete(url);
      }
    };
  };
}

const watchActive = watchProgress<ProcessingActiveSnapshot>({
  metrics: true, recheck: snapshot => Boolean(snapshot?.generalSync)
});
const watchRun = watchProgress<GeneralSyncRunDetail>({ recheck: snapshot => Boolean(snapshot) });
const watchReplay = watchProgress<DashboardErrorReplaySnapshot>();
const watchUnpaid = watchProgress<UnpaidProgress>({ recheck: () => true });

function validCounts(counts: UnpaidProgress | null | undefined): counts is UnpaidProgress {
  return Boolean(counts && Number.isSafeInteger(counts.total) && Number.isSafeInteger(counts.processed)
    && counts.processed >= 0 && counts.processed <= counts.total);
}

export function observeProcessingActive(listener: ProgressListener<ProcessingActiveSnapshot>) {
  return watchActive("/api/processing/active", (snapshot, error) => {
    if (typeof snapshot?.active !== "boolean") return listener(null, error ?? "Processamento ativo indisponível.");
    if (snapshot.generalSync && !validCounts(snapshot.uniqueUnpaidProgress)) {
      return listener({ ...snapshot, uniqueUnpaidProgress: null }, null);
    }
    listener(snapshot, null);
  });
}

export function observeGeneralSyncRun(runId: string | null, listener: ProgressListener<GeneralSyncRunDetail>) {
  return watchRun(`/api/dashboard/general-sync/${runId ? encodeURIComponent(runId) : "active"}`, listener);
}

export function observeDashboardErrorReplay(runId: string, listener: ProgressListener<DashboardErrorReplaySnapshot>) {
  return watchReplay(`/api/dashboard/general-sync/${encodeURIComponent(runId)}/error-reprocess-status`, listener);
}

export function observeUniqueUnpaidProgress(
  runId: string, appliedFilters: string, paused: boolean, listener: ProgressListener<UnpaidProgress>
) {
  const unavailable = "Não foi possível atualizar as parcelas únicas.";
  // /processing/active excludes paused runs and only covers the unfiltered scope.
  if (!paused && !appliedFilters) {
    return observeProcessingActive((snapshot, error) => {
      if (snapshot?.generalSync?.id !== runId) return listener(null, error);
      const counts = snapshot.uniqueUnpaidProgress;
      listener(counts ?? null, counts ? null : unavailable);
    });
  }
  const params = new URLSearchParams(appliedFilters);
  params.set("runId", runId);
  return watchUnpaid(`/api/dashboard/general-sync/unpaid-progress?${params}`, (counts, error) => {
    if (!validCounts(counts)) return listener(null, error ?? unavailable);
    listener(counts, null);
  });
}
