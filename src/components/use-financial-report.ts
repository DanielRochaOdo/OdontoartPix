"use client";

import { useEffect, useRef, useState } from "react";

export function useFinancialReport<T>(initial: T, url: string, enabled = true) {
  const firstUrl = useRef(url);
  const [state, setState] = useState({ url, data: initial, error: "" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || (url === firstUrl.current && attempt === 0)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.error?.message || "Não foi possível carregar o relatório.");
        if (!controller.signal.aborted) setState({ url, data: result.data as T, error: "" });
      } catch (error) {
        if (!controller.signal.aborted) setState(previous => ({ ...previous, url, error: error instanceof Error ? error.message : "Falha ao carregar." }));
      }
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [url, enabled, attempt]);
  // Voltar aos filtros iniciais não deve mostrar a resposta de outro recorte.
  const initialSelection = url === firstUrl.current && attempt === 0;
  return { data: initialSelection ? initial : state.data,
    loading: enabled && !initialSelection && state.url !== url,
    error: initialSelection || state.url !== url ? "" : state.error,
    retry: () => setAttempt(value => value + 1) };
}
