"use client";

import { useEffect, useRef, useState } from "react";

type ReportResult<T> = { url: string; source: T | null; data: T | null; error: string };

export function useFinancialReport<T>(initial: T | null, url: string, enabled = true, search?: string) {
  const [result, setResult] = useState<ReportResult<T> | null>(
    initial === null ? null : { url, source: initial, data: initial, error: "" }
  );
  const lastSearch = useRef(search);
  const current = enabled && result?.url === url && result.source === initial ? result : null;

  useEffect(() => {
    if (current) return;
    // Ao voltar a um filtro anterior, consulte novamente em vez de reaproveitar o resultado antigo.
    setResult(null);
    if (!enabled) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        const result = await response.json();
        if (!response.ok || result?.success !== true || result.data == null) {
          throw new Error(result?.error?.message || `Resposta inválida do relatório (HTTP ${response.status}).`);
        }
        if (!controller.signal.aborted) setResult({ url, source: initial, data: result.data, error: "" });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("[FINANCIAL_REPORT_REQUEST_FAILED]", { route: url.split("?")[0], error });
        setResult({ url, source: initial, data: null, error: error instanceof Error ? error.message : "Falha ao carregar o relatório." });
      }
    }
    const typing = lastSearch.current !== search;
    lastSearch.current = search;
    const timer = typing ? setTimeout(load, 200) : undefined;
    if (!typing) void load();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [url, enabled, initial, search, current]);

  return { data: current?.data, loading: enabled && !current, error: current?.error, retry: () => setResult(null) };
}
