import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { GET as globalGET } from "@/app/api/processing/active/route";
import { GET as dashboardGET } from "@/app/api/dashboard/general-sync/unpaid-progress/route";
import {
  DASHBOARD_GLOBAL_UNPAID_PROGRESS_SQL as GLOBAL_SQL,
  DASHBOARD_UNIQUE_UNPAID_PROGRESS_SQL as SQL,
  getDashboardUniqueUnpaidProgress
} from "@/lib/dashboard-unique-unpaid-progress";

const mocks = vi.hoisted(() => ({
  db: vi.fn(), auth: vi.fn(), connect: vi.fn(), query: vi.fn(), release: vi.fn()
}));
vi.mock("@/lib/db/pool", () => ({
  dbQuery: mocks.db,
  getDbPool: () => ({ connect: mocks.connect })
}));
vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser: mocks.auth }));

const runId = "a0000000-0000-4000-8000-000000000001";
const batch = "b0000000-0000-4000-8000-000000000002";
const counters = { total: 20, processed: 5 };
const request = (extra = "") => new Request("http://localhost/api/dashboard/general-sync/unpaid-progress?runId=" + runId + extra);
const current = {
  id: runId, status: "running", trigger_source: "manual", sync_mode: "full_sync",
  campaign_count: 1, batch_count: 2, record_count: 100, processed_count: 60,
  success_count: 60, error_count: 0
};
function financialCalls() {
  return mocks.db.mock.calls.filter(([sql]) => sql === SQL || sql === GLOBAL_SQL);
}
function deferred() {
  let resolve!: (v: { rows: typeof counters[] }) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<{ rows: typeof counters[] }>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
function setup(sqlRead: (...args: unknown[]) => unknown, active = true) {
  mocks.db.mockImplementation(async (sql: string, params: unknown) => {
    if (sql === SQL || sql === GLOBAL_SQL) return sqlRead(params);
    if (sql.includes("from processing_jobs")) return { rows: [] };
    if (sql.includes("from general_sync_runs")) return { rows: active ? [current] : [] };
    throw new Error("unexpected query");
  });
}

describe("051-A.2 real endpoint handlers with controlled database", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.auth.mockResolvedValue({ ok: true, user: { id: "authorized" } });
    mocks.connect.mockResolvedValue({ query: mocks.query, release: mocks.release });
    mocks.query.mockImplementation(async (sql: string, params: unknown) => {
      if (sql === GLOBAL_SQL) return mocks.db(sql, params);
      if (["begin read only", "SET LOCAL jit = off", "commit", "rollback"].includes(sql)) return;
      throw new Error("Unexpected transaction command: " + sql);
    });
  });

  it("shares only pending job, run and financial queries across authorized requests", async () => {
    setup(() => ({ rows: [counters] }));
    const responses = await Promise.all(Array.from({ length: 20 }, () => globalGET()));
    expect(mocks.auth).toHaveBeenCalledTimes(20);
    expect(mocks.db).toHaveBeenCalledTimes(3);
    expect(financialCalls()).toHaveLength(1);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.query.mock.calls).toEqual([
      ["begin read only"], ["SET LOCAL jit = off"], [GLOBAL_SQL, [runId]], ["commit"]
    ]);
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(false);
    for (const response of responses) {
      expect((await response.json()).data).toMatchObject({
        generalSync: { id: runId }, uniqueUnpaidProgress: counters
      });
    }
    await globalGET();
    expect(mocks.db).toHaveBeenCalledTimes(6);
    expect(mocks.connect).toHaveBeenCalledTimes(2);
  });

  it("rechecks the active run while a previous financial count is still pending", async () => {
    const gate = deferred();
    setup(() => gate.promise);
    const first = globalGET();
    await vi.waitFor(() => expect(financialCalls()).toHaveLength(1));
    setup(() => { throw new Error("unexpected financial query"); }, false);
    const next = await globalGET();
    expect((await next.json()).data).toMatchObject({ generalSync: null, uniqueUnpaidProgress: null });
    gate.resolve({ rows: [counters] });
    expect((await (await first).json()).data.generalSync.id).toBe(runId);
    expect(mocks.db).toHaveBeenCalledTimes(5);
  });

  it.each(["processing_jobs", "general_sync_runs"])("clears a failed shared read of %s", async table => {
    mocks.db.mockImplementation(async (sql: string) => {
      if (sql.includes(`from ${table}`)) throw new Error("controlled read failure");
      return { rows: [] };
    });
    const responses = await Promise.all([globalGET(), globalGET()]);
    expect(responses.map(response => response.status)).toEqual([500, 500]);
    expect(mocks.db.mock.calls.filter(([sql]) => sql.includes(`from ${table}`))).toHaveLength(1);
    setup(() => ({ rows: [counters] }));
    expect((await (await globalGET()).json()).data.uniqueUnpaidProgress).toEqual(counters);
  });

  it("authenticates both routes and shares an overlapping unfiltered read", async () => {
    const gate = deferred();
    setup(() => gate.promise);
    const global = globalGET();
    await vi.waitFor(() => expect(financialCalls()).toHaveLength(1));
    const dashboard = dashboardGET(request());
    // Both auth calls have started; yield to finish dashboard admission.
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(mocks.auth).toHaveBeenCalledTimes(2);
    expect(financialCalls()).toEqual([[GLOBAL_SQL, [runId]]]);
    gate.resolve({ rows: [counters] });
    const [g, d] = await Promise.all([global, dashboard]);
    expect((await g.json()).data).toMatchObject({ uniqueUnpaidProgress: counters, totalItems: 100, processedItems: 60 });
    expect((await d.json()).data).toEqual(counters);
    expect(financialCalls()).toHaveLength(1);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    await dashboardGET(request());
    expect(financialCalls()).toHaveLength(2);
  });

  it.each(["campaignId", "batchId"])("keeps the session settings for %s", async filter => {
    setup(() => ({ rows: [counters] }));
    const response = await dashboardGET(request(`&${filter}=${batch}`));
    expect((await response.json()).data).toEqual(counters);
    expect(financialCalls()).toEqual([[SQL, [runId, filter === "campaignId" ? [batch] : [], filter === "batchId" ? [batch] : []]]]);
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("never replaces filtered financial counts with the global scope", async () => {
    const gate = deferred();
    setup((params: unknown) => {
      const values = params as [string] | [string, string[], string[]];
      return values.length === 3 && values[2].length ? { rows: [{ total: 2, processed: 1 }] } : gate.promise;
    });
    const global = globalGET();
    await vi.waitFor(() => expect(financialCalls()).toHaveLength(1));
    const d = await dashboardGET(request("&batchId=" + batch));
    expect((await d.json()).data).toEqual({ total: 2, processed: 1 });
    expect(financialCalls()[0]).toEqual([GLOBAL_SQL, [runId]]);
    expect(financialCalls()[1]).toEqual([SQL, [runId, [], [batch]]]);
    expect(financialCalls()).toHaveLength(2);
    gate.resolve({ rows: [counters] });
    expect((await (await global).json()).data.uniqueUnpaidProgress).toEqual(counters);
  });

  it("preserves both endpoint error contracts and allows a fresh retry", async () => {
    const gate = deferred();
    setup(() => gate.promise);
    const global = globalGET();
    await vi.waitFor(() => expect(financialCalls()).toHaveLength(1));
    const dashboard = dashboardGET(request());
    await new Promise<void>(resolve => setImmediate(resolve));
    gate.reject(new Error("controlled failure"));
    const [g, d] = await Promise.all([global, dashboard]);
    expect((await g.json()).data).toMatchObject({ uniqueUnpaidProgress: null, totalItems: 100 });
    expect(d.status).toBe(500);
    expect(financialCalls()).toHaveLength(1);
    expect(mocks.query).toHaveBeenLastCalledWith("rollback");
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(false);
    setup(() => ({ rows: [counters] }));
    expect((await (await dashboardGET(request())).json()).data).toEqual(counters);
    expect(financialCalls()).toHaveLength(2);
  });

  it.each(["begin read only", "SET LOCAL jit = off", "commit"])("propagates a failure of %s and releases after rollback", async command => {
    const failure = new Error("failed " + command);
    const query = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, params: unknown) => {
      if (sql === command) throw failure;
      return query(sql, params);
    });
    setup(() => ({ rows: [counters] }));
    await expect(getDashboardUniqueUnpaidProgress({ runId, campaignIds: [], batchIds: [] })).rejects.toBe(failure);
    expect(financialCalls()).toHaveLength(command === "commit" ? 1 : 0);
    expect(mocks.query).toHaveBeenLastCalledWith("rollback");
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("discards a connection with a failed rollback and preserves both errors", async () => {
    const failure = new Error("failed SET LOCAL");
    const rollback = new Error("connection lost");
    mocks.query.mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure).mockRejectedValueOnce(rollback);
    await expect(getDashboardUniqueUnpaidProgress({ runId, campaignIds: [], batchIds: [] })).rejects.toMatchObject({
      errors: [failure, rollback], cause: failure, message: expect.stringMatching(/failed SET LOCAL.*connection lost/)
    });
    expect(mocks.query).toHaveBeenLastCalledWith("rollback");
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(mocks.db).not.toHaveBeenCalled();
  });

  it("reports missing or inconsistent aggregates rather than showing a zero counter", async () => {
    setup(() => ({ rows: [] }));
    expect((await dashboardGET(request())).status).toBe(500);
    setup(() => ({ rows: [counters, counters] }));
    expect((await dashboardGET(request())).status).toBe(500);
    setup(() => ({ rows: [{ processed: 10, total: 2 }] }));
    expect((await (await globalGET()).json()).data.uniqueUnpaidProgress).toBeNull();
  });

  it("rejects unauthorized requests and invalid filters before querying", async () => {
    mocks.auth.mockImplementation(async () => ({ ok: false, response: NextResponse.json({}, { status: 403 }) }));
    expect((await globalGET()).status).toBe(403);
    expect((await dashboardGET(request())).status).toBe(403);
    expect(mocks.db).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValue({ ok: true });
    expect((await dashboardGET(request("&batchId=invalid"))).status).toBe(400);
    expect(mocks.db).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("does not query financial progress on the global route without an active run", async () => {
    setup(() => { throw new Error("unexpected financial query"); }, false);
    expect((await (await globalGET()).json()).data).toMatchObject({ active: false, uniqueUnpaidProgress: null });
    expect(financialCalls()).toHaveLength(0);
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
