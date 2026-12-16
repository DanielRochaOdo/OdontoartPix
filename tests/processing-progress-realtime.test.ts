import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  observeDashboardErrorReplay,
  observeGeneralSyncRun,
  observeProcessingActive,
  observeUniqueUnpaidProgress,
  subscribeProcessingRealtime
} from "@/lib/processing-realtime";

const runId = "a0000000-0000-4000-8000-000000000001";
const batch = "b0000000-0000-4000-8000-000000000002";
const ok = (data: unknown) => Response.json({ success: true, data });
const active = (processed: number) => ({
  active: true, generalSync: { id: runId }, uniqueUnpaidProgress: { processed, total: 1_000 }
});
const http = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const stops: (() => void)[] = [];
let events: EventTarget;
let page: EventTarget & { visibilityState: string };
const close = vi.fn();
const emit = (name = "change") => events.dispatchEvent(new Event(name));
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  http.mockReset();
  close.mockReset();
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal("BroadcastChannel", class { close() {} });
  vi.stubGlobal("fetch", http);
  vi.stubGlobal("EventSource", class extends EventTarget {
    constructor() { super(); events = this; }
    close = close;
  });
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("progresso da sincronização por aba", () => {
  it("1.000 eventos em 10 s geram 11 pedidos compartilhados, com o último valor confirmado", async () => {
    let processed = 0;
    http.mockImplementation(async () => ok(active(processed)));
    const indicator = vi.fn(), card = vi.fn(), other = vi.fn();
    stops.push(observeProcessingActive(indicator), observeUniqueUnpaidProgress(runId, "", false, card));
    stops.push(subscribeProcessingRealtime(other));
    await tick();
    for (let i = 0; i < 1_000; i++) {
      processed++;
      emit();
      await tick(10);
    }
    expect(other).toHaveBeenCalledTimes(1_000);
    expect(http).toHaveBeenCalledTimes(11);
    expect(http.mock.calls.every(([url]) => url === "/api/processing/active")).toBe(true);
    expect(card).toHaveBeenCalledTimes(11);
    expect(card).toHaveBeenLastCalledWith(active(1_000).uniqueUnpaidProgress, null);
    expect(indicator).toHaveBeenLastCalledWith(active(1_000), null);
    await tick(9_999);
    expect(http).toHaveBeenCalledTimes(11);
  });

  it("preserva o último evento durante leitura lenta sem disparar leituras paralelas", async () => {
    let finish!: (response: Response) => void;
    http.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(ok({ active: false, generalSync: null }));
    const card = vi.fn(), indicator = vi.fn();
    stops.push(observeProcessingActive(indicator), observeUniqueUnpaidProgress(runId, "", false, card));
    await tick();
    for (let i = 0; i < 100; i++) emit();
    await tick(2_000);
    expect(http).toHaveBeenCalledTimes(1);
    finish(ok(active(10)));
    await tick(10);
    expect(http).toHaveBeenCalledTimes(2);
    expect(indicator).toHaveBeenLastCalledWith({ active: false, generalSync: null }, null);
    expect(card).toHaveBeenLastCalledWith(null, null);
    await tick(20_000);
    expect(http).toHaveBeenCalledTimes(2);
  });

  it("separa filtros, pausa e execução, sem usar totais globais para outra execução", async () => {
    const scoped = { total: 10, processed: 3 };
    http.mockImplementation(async url => {
      if (url === "/api/processing/active") return ok(active(5));
      const params = new URL(url, "http://localhost").searchParams;
      return ok(params.has("batchId") ? scoped : { total: 4, processed: 1 });
    });
    const filtered = vi.fn(), duplicate = vi.fn(), otherRun = vi.fn(), paused = vi.fn();
    stops.push(observeUniqueUnpaidProgress(runId, "batchId=" + batch, false, filtered));
    stops.push(observeUniqueUnpaidProgress(runId, "batchId=" + batch, false, duplicate));
    stops.push(observeUniqueUnpaidProgress(batch, "", false, otherRun));
    stops.push(observeUniqueUnpaidProgress(batch, "", true, paused));
    await tick();
    expect(http).toHaveBeenCalledTimes(3);
    expect(http.mock.calls.map(([url]) => url)).toEqual(expect.arrayContaining([
      `/api/dashboard/general-sync/unpaid-progress?batchId=${batch}&runId=${runId}`,
      `/api/dashboard/general-sync/unpaid-progress?runId=${batch}`
    ]));
    expect(filtered).toHaveBeenCalledWith(scoped, null);
    expect(duplicate).toHaveBeenCalledWith(scoped, null);
    expect(paused).toHaveBeenCalledWith({ total: 4, processed: 1 }, null);
    expect(otherRun).toHaveBeenCalledWith(null, null);
  });

  it("remove contadores em falha ou ausência de dados financeiros e lê novamente após reconexão", async () => {
    http.mockResolvedValueOnce(ok(active(1)))
      .mockResolvedValueOnce(Response.json({ success: false, error: { message: "Falha no banco" } }, { status: 500 }))
      .mockResolvedValueOnce(ok({ ...active(2), uniqueUnpaidProgress: null, processedItems: 80 }))
      .mockResolvedValueOnce(ok(active(3)));
    const card = vi.fn(), indicator = vi.fn();
    stops.push(observeProcessingActive(indicator), observeUniqueUnpaidProgress(runId, "", false, card));
    await tick();
    emit();
    await tick(1_000);
    expect(indicator).toHaveBeenLastCalledWith(null, "Falha no banco");
    expect(card).toHaveBeenLastCalledWith(null, "Falha no banco");
    emit("ready");
    await tick(1_000);
    expect(card).toHaveBeenLastCalledWith(null, expect.stringContaining("parcelas únicas"));
    emit("ready");
    await tick(1_000);
    expect(card).toHaveBeenLastCalledWith(active(3).uniqueUnpaidProgress, null);
  });

  it("cancela o filtro anterior e recusa totais inconsistentes sem exibir dados antigos", async () => {
    let finish!: (response: Response) => void;
    http.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(ok({ total: 5, processed: 1 }))
      .mockResolvedValueOnce(ok({ total: 5, processed: 9 }));
    const card = vi.fn();
    const stop = observeUniqueUnpaidProgress(runId, "batchId=" + batch, false, card);
    await tick();
    stop();
    expect(http.mock.calls[0][1].signal?.aborted).toBe(true);
    stops.push(observeUniqueUnpaidProgress(runId, "campaignId=" + batch, false, card));
    await tick();
    finish(ok({ total: 10, processed: 3 }));
    await tick(1);
    expect(card).toHaveBeenCalledTimes(1);
    expect(card).toHaveBeenLastCalledWith({ total: 5, processed: 1 }, null);
    emit();
    await tick(1_000);
    expect(card).toHaveBeenLastCalledWith(null, expect.stringContaining("parcelas únicas"));
  });

  it("descarta resposta tardia da aba oculta, relê ao voltar e libera recursos ao sair", async () => {
    let finish!: (response: Response) => void;
    http.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(ok(active(9)));
    const card = vi.fn();
    const stop = observeUniqueUnpaidProgress(runId, "", false, card);
    stops.push(stop);
    await tick();
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    expect(http.mock.calls[0][1].signal?.aborted).toBe(true);
    emit();
    await tick(20_000);
    expect(http).toHaveBeenCalledTimes(1);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await tick();
    finish(ok(active(2)));
    await tick(1);
    expect(card).toHaveBeenCalledTimes(1);
    expect(card).toHaveBeenLastCalledWith(active(9).uniqueUnpaidProgress, null);
    emit();
    stops.pop()!();
    expect(close).toHaveBeenCalledTimes(1);
    await tick(20_000);
    expect(http).toHaveBeenCalledTimes(2);
  });

  it("atualiza detalhes e erros uma vez por janela e mantém a verificação periódica da execução", async () => {
    http.mockImplementation(async () => ok({ id: runId }));
    const detail = vi.fn(), replay = vi.fn();
    stops.push(observeGeneralSyncRun(runId, detail), observeDashboardErrorReplay(runId, replay));
    await tick();
    for (let i = 0; i < 100; i++) emit();
    await tick(1_000);
    expect(http).toHaveBeenCalledTimes(4);
    expect(detail).toHaveBeenCalledTimes(2);
    expect(replay).toHaveBeenCalledTimes(2);
    await tick(10_010);
    expect(detail).toHaveBeenCalledTimes(3);
    expect(replay).toHaveBeenCalledTimes(2);
  });
});
