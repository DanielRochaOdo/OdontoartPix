import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  enqueueBatchJob,
  enqueueBatchJobWithReuse,
  enqueueCampaignJobs,
  PROCESSING_PRIORITIES
} from "@/lib/batch-job-service";
import { getDbPool } from "@/lib/db/pool";
import { withTransaction } from "@/lib/db/transaction";
import { createLocalGeneralSyncRun } from "@/lib/general-sync-start";
import { advanceClaimedLocalGeneralSyncRun } from "@/lib/general-sync-advance";
import { reconcileClaimedLocalGeneralSyncRun } from "@/lib/general-sync-reconcile";
import { getGeneralSyncRun } from "@/lib/general-sync-read";
import { reuseSuccessfulGeneralSyncTargets } from "@/lib/general-sync-unique-targets";
import { queueMemberReprocess } from "@/lib/member-reprocess-queue";
import { resetProcessingConfigForTests } from "@/lib/processing-config";

const describeDatabase = process.env.CI === "true" ? describe.sequential : describe.skip;

let requestedBy = "";

async function resetOperationalData() {
  await getDbPool().query(
    `truncate table campaigns, members, general_sync_runs, processing_jobs restart identity cascade`
  );
  resetProcessingConfigForTests();
}

async function createCampaign(name = "Regression campaign") {
  const result = await getDbPool().query<{ id: string }>(
    `insert into campaigns(name, status, created_by)
     values ($1, 'rascunho', $2::uuid)
     returning id`,
    [name, requestedBy]
  );
  return result.rows[0]!.id;
}

async function createBatch(campaignId: string, name: string) {
  const result = await getDbPool().query<{ id: string }>(
    `insert into campaign_batches(campaign_id, name, status, created_by)
     values ($1::uuid, $2, 'aguardando', $3::uuid)
     returning id`,
    [campaignId, name, requestedBy]
  );
  return result.rows[0]!.id;
}

async function createMemberLink(input: {
  campaignId: string;
  batchId: string;
  processingStatus?: string;
  paymentStatus?: string | null;
  targetInstallmentId?: string;
  lastError?: string | null;
}) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 20);
  const memberResult = await getDbPool().query<{ id: string }>(
    `insert into members(cpf, cpf_hash, name, external_user_code)
     values ($1, $2, $3, $4)
     returning id`,
    [
      `9${suffix.slice(0, 10)}`,
      `hash-${suffix}`,
      `Associado ${suffix.slice(0, 6)}`,
      suffix.slice(0, 9)
    ]
  );
  const memberId = memberResult.rows[0]!.id;

  const linkResult = await getDbPool().query<{ id: string }>(
    `insert into campaign_batch_members(
       campaign_id, batch_id, member_id, target_installment_id,
       processing_status, payment_status, last_error, next_check_at
     ) values (
       $1::uuid, $2::uuid, $3::uuid, $4,
       $5, $6, $7, now()
     )
     returning id`,
    [
      input.campaignId,
      input.batchId,
      memberId,
      input.targetInstallmentId ?? String(6500000 + Math.floor(Math.random() * 100000)),
      input.processingStatus ?? "pending",
      input.paymentStatus ?? "unpaid",
      input.lastError ?? null
    ]
  );

  return {
    memberId,
    memberLinkId: linkResult.rows[0]!.id
  };
}

// The financial canon rejects older observations. Backdate the imported
// fixture before simulating an ERP check that occurred minutes ago.
async function allowHistoricErpCheck(batchId: string) {
  await getDbPool().query(
    `update member_target_installments
        set financial_observed_at = now() - interval '3 hours'
      where id in (
        select target_installment_ref_id
          from campaign_batch_members
         where batch_id = $1::uuid
      )`,
    [batchId]
  );
}

async function createScheduledRun() {
  const run = await getDbPool().query<{ id: string }>(
    `insert into general_sync_runs(request_key, status, trigger_source, sync_mode)
     values ($1, 'running', 'scheduled', 'scheduled_recheck') returning id`, [randomUUID()]
  );
  return run.rows[0]!.id;
}

describeDatabase("processing integration regression", () => {
  beforeAll(async () => {
    const email = "ci-processing-regression@odontoart.test";
    await getDbPool().query(
      `insert into users(name, email, password_hash, role, active)
       values ('CI Processing Regression', $1, 'not-used', 'administrador', true)
       on conflict do nothing`,
      [email]
    );
    const user = await getDbPool().query<{ id: string }>(
      `select id from users where lower(email) = lower($1) limit 1`,
      [email]
    );
    requestedBy = user.rows[0]!.id;
  });

  beforeEach(async () => {
    await resetOperationalData();
  });

  afterAll(async () => {
    await resetOperationalData();
    await getDbPool().query(
      `delete from users where lower(email) = lower('ci-processing-regression@odontoart.test')`
    );
    await getDbPool().end();
  });

  it("associado: reprocessamento individual cria job fechado de exatamente um alvo", async () => {
    const campaignId = await createCampaign();
    const batchId = await createBatch(campaignId, "Lote associado");
    const { memberLinkId } = await createMemberLink({
      campaignId,
      batchId,
      processingStatus: "error",
      paymentStatus: "unpaid",
      targetInstallmentId: "6618828",
      lastError: "Erro anterior"
    });

    const job = await withTransaction(async (client) => queueMemberReprocess(
      client,
      {
        id: memberLinkId,
        campaign_id: campaignId,
        batch_id: batchId,
        target_installment_id: "6618828",
        payment_status: "unpaid"
      },
      requestedBy
    ));

    expect(job).not.toBeNull();

    const storedJob = await getDbPool().query<{
      processing_scope: string;
      target_member_link_id: string | null;
      total_items: number;
      processing_priority: number;
    }>(
      `select processing_scope, target_member_link_id, total_items, processing_priority
         from processing_jobs
        where id = $1::uuid`,
      [job!.id]
    );

    expect(storedJob.rows[0]).toMatchObject({
      processing_scope: "member",
      target_member_link_id: memberLinkId,
      total_items: 1,
      processing_priority: PROCESSING_PRIORITIES.member
    });

    const member = await getDbPool().query<{
      processing_status: string;
      processing_attempts: number;
      processing_error_code: string | null;
      last_error: string | null;
    }>(
      `select processing_status, processing_attempts, processing_error_code, last_error
         from campaign_batch_members
        where id = $1::uuid`,
      [memberLinkId]
    );

    expect(member.rows[0]).toMatchObject({
      processing_status: "pending",
      processing_attempts: 0,
      processing_error_code: null,
      last_error: null
    });
  });

  it("lote: cria somente um job batch com a quantidade elegivel", async () => {
    const campaignId = await createCampaign();
    const batchId = await createBatch(campaignId, "Lote regressao");
    await createMemberLink({ campaignId, batchId, processingStatus: "pending", paymentStatus: "unpaid" });
    await createMemberLink({ campaignId, batchId, processingStatus: "completed", paymentStatus: "paid" });

    const job = await enqueueBatchJob({
      campaignId,
      batchId,
      requestedBy,
      includeErrors: false,
      processingOrigin: "manual",
      processingScope: "batch",
      processingPriority: PROCESSING_PRIORITIES.batch
    });

    expect(job).toMatchObject({
      batch_id: batchId,
      total_items: 1,
      include_errors: false,
      processing_scope: "batch",
      processing_priority: PROCESSING_PRIORITIES.batch,
      created: true
    });
  });

  it("rechecagem agendada reaproveita apenas resultados recentes, concluidos e ainda validos", async () => {
    const campaignId = await createCampaign();
    const batchId = await createBatch(campaignId, "Lote reaproveitamento");
    const fresh = await createMemberLink({ campaignId, batchId, processingStatus: "completed", paymentStatus: "unpaid" });
    const old = await createMemberLink({ campaignId, batchId, processingStatus: "completed", paymentStatus: "unpaid" });
    const error = await createMemberLink({ campaignId, batchId, processingStatus: "error", paymentStatus: "unpaid" });
    const noErpTimestamp = await createMemberLink({ campaignId, batchId, processingStatus: "completed", paymentStatus: "unpaid" });
    const noNextCheck = await createMemberLink({ campaignId, batchId, processingStatus: "completed", paymentStatus: "unpaid" });
    await allowHistoricErpCheck(batchId);

    await getDbPool().query(
      `update campaign_batch_members
          set last_erp_status_at = case
                when id = $1::uuid then now() - interval '5 minutes'
                else now() - interval '90 minutes'
              end,
              next_check_at = now() + interval '40 minutes'
        where id = any($2::uuid[])`,
      [fresh.memberLinkId, [fresh.memberLinkId, old.memberLinkId]]
    );
    await getDbPool().query(
      `update campaign_batch_members
          set next_check_at = now() + interval '40 minutes'
        where id = $1::uuid`,
      [noErpTimestamp.memberLinkId]
    );
    await getDbPool().query(
      `update campaign_batch_members
          set last_erp_status_at = now() - interval '5 minutes',
              next_check_at = null
        where id = $1::uuid`,
      [noNextCheck.memberLinkId]
    );

    const result = await enqueueBatchJobWithReuse({
      campaignId,
      batchId,
      requestedBy,
      scheduledRecheck: true,
      reuseWindow: {
        startedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 60_000).toISOString()
      },
      processingOrigin: "dashboard",
      processingScope: "dashboard"
    });

    expect(result.reusedCount).toBe(1);
    expect(result.job?.total_items).toBe(4);
    const states = await getDbPool().query<{ id: string; processing_status: string }>(
      `select id, processing_status from campaign_batch_members where batch_id = $1`,
      [batchId]
    );
    const status = new Map(states.rows.map((row) => [row.id, row.processing_status]));
    expect(status.get(fresh.memberLinkId)).toBe("completed");
    expect(status.get(old.memberLinkId)).toBe("pending");
    expect(status.get(error.memberLinkId)).toBe("pending");
    expect(status.get(noErpTimestamp.memberLinkId)).toBe("pending");
    expect(status.get(noNextCheck.memberLinkId)).toBe("pending");
  });

  it("rechecagem nao reaproveita verificacao cujo prazo ja venceu", async () => {
    const campaignId = await createCampaign();
    const batchId = await createBatch(campaignId, "Lote resultado vencido");
    const member = await createMemberLink({ campaignId, batchId, processingStatus: "completed", paymentStatus: "unpaid" });
    await allowHistoricErpCheck(batchId);
    await getDbPool().query(
      `update campaign_batch_members
          set last_erp_status_at = now() - interval '5 minutes',
              next_check_at = now() - interval '1 minute'
        where id = $1::uuid`,
      [member.memberLinkId]
    );

    const result = await enqueueBatchJobWithReuse({
      campaignId,
      batchId,
      requestedBy,
      scheduledRecheck: true,
      reuseWindow: {
        startedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 60_000).toISOString()
      },
      processingOrigin: "dashboard",
      processingScope: "dashboard"
    });

    expect(result.reusedCount).toBe(0);
    expect(result.job?.total_items).toBe(1);
  });

  it("processamento manual nao reaproveita resultados mesmo com janela informada", async () => {
    const campaignId = await createCampaign();
    const batchId = await createBatch(campaignId, "Lote manual");
    const member = await createMemberLink({ campaignId, batchId, processingStatus: "completed", paymentStatus: "unpaid" });
    await allowHistoricErpCheck(batchId);
    await getDbPool().query(
      `update campaign_batch_members
          set last_erp_status_at = now() - interval '5 minutes',
              next_check_at = now() + interval '40 minutes'
        where id = $1::uuid`,
      [member.memberLinkId]
    );

    const result = await enqueueBatchJobWithReuse({
      campaignId,
      batchId,
      requestedBy,
      reuseWindow: {
        startedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 60_000).toISOString()
      },
      processingOrigin: "manual",
      processingScope: "batch"
    });

    expect(result.reusedCount).toBe(0);
    expect(result.job?.total_items).toBe(1);
  });

  it.each([true, false])("rechecagem respeita o escopo inicial, retomada e erros com reuso %s", async enabled => {
    const campaignId = await createCampaign();
    const sourceId = await createBatch(campaignId, "Origem");
    const batchId = await createBatch(campaignId, "Destino");
    const links: string[] = [];
    for (let i = 0; i < 6; i++) {
      const member = await createMemberLink({ campaignId, batchId, processingStatus: "completed" });
      links.push(member.memberLinkId);
    }
    const [served, sameBatch, noSnapshot, unchecked, residualClaim, replay] = links;
    const pool = getDbPool();
    const runId = await createScheduledRun();
    await pool.query(
      `insert into general_sync_run_eligible_links(run_id, member_link_id, batch_id, target_installment_ref_id)
       select $1, id, batch_id, target_installment_ref_id from campaign_batch_members
        where batch_id = $2 and id <> $3`, [runId, batchId, noSnapshot]
    );
    await pool.query(
      `insert into general_sync_run_installments(run_id, target_installment_ref_id, source_batch_id)
       select $1, target_installment_ref_id, case when id = $3 then batch_id else $4::uuid end
         from campaign_batch_members where batch_id = $2 and id <> $5`,
      [runId, batchId, sameBatch, sourceId, unchecked]
    );
    await pool.query(
      "update campaign_batch_members set claim_token = gen_random_uuid(), claimed_at = now() where id = $1",
      [residualClaim]
    );
    await pool.query(
      `insert into dashboard_error_reprocess_items(request_id, run_id, batch_id, campaign_batch_member_id)
       values (gen_random_uuid(), $1, $2, $3)`, [runId, batchId, replay]
    );
    await pool.query(
      `with request as (insert into filtered_error_reprocess_requests default values returning id)
       insert into filtered_error_reprocess_items(request_id, member_link_id, campaign_id, batch_id)
       select id, $1, $2, $3 from request`, [replay, campaignId, batchId]
    );
    vi.stubEnv("GENERAL_SYNC_UNIQUE_TARGETS_ENABLED", String(enabled));
    try {
      const result = await enqueueBatchJobWithReuse({
        campaignId, batchId, requestedBy, scheduledRecheck: true,
        processingOrigin: "dashboard", generalSyncRunId: runId
      });
      expect(result.reusedCount).toBe(enabled ? 3 : 0);
      expect(result.job?.total_items).toBe(enabled ? 2 : 6);
      const state = await pool.query(
        `select id, processing_status, claim_token, claimed_at, next_check_at > now() as scheduled
           from campaign_batch_members where batch_id = $1`, [batchId]
      );
      expect(state.rows).toHaveLength(6);
      for (const row of state.rows) {
        const checked = enabled && [served, sameBatch, residualClaim, replay].includes(row.id);
        expect(row).toMatchObject({
          processing_status: checked ? "completed" : "pending",
          scheduled: checked ? true : null, claim_token: null, claimed_at: null
        });
      }
      const requests = await pool.query(
        `select status from dashboard_error_reprocess_items where campaign_batch_member_id = $1
         union all select status from filtered_error_reprocess_items where member_link_id = $1`, [replay]
      );
      expect(requests.rows.map(row => row.status)).toEqual(Array(2).fill(enabled ? "resolved" : "queued"));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("não reaproveita a consulta de um vínculo que mudou de lote ou de parcela", async () => {
    const campaignId = await createCampaign();
    const sourceId = await createBatch(campaignId, "Origem");
    const batchId = await createBatch(campaignId, "Destino");
    const otherBatch = await createBatch(campaignId, "Outro");
    const changed = await createMemberLink({ campaignId, batchId, processingStatus: "completed" });
    const moved = await createMemberLink({ campaignId, batchId });
    const runId = await createScheduledRun();
    const pool = getDbPool();
    await pool.query(
      `with eligible as (
         insert into general_sync_run_eligible_links(run_id, member_link_id, batch_id, target_installment_ref_id)
         select $1, id, batch_id, target_installment_ref_id from campaign_batch_members where batch_id = $2
         returning run_id, target_installment_ref_id
       )
       insert into general_sync_run_installments(run_id, target_installment_ref_id, source_batch_id)
       select run_id, target_installment_ref_id, $3 from eligible`, [runId, batchId, sourceId]
    );
    await pool.query("update campaign_batch_members set batch_id = $1 where id = $2", [otherBatch, moved.memberLinkId]);
    await pool.query("update campaign_batch_members set target_installment_id = '54002' where id = $1", [changed.memberLinkId]);
    vi.stubEnv("GENERAL_SYNC_UNIQUE_TARGETS_ENABLED", "true");
    try {
      const result = await enqueueBatchJobWithReuse({
        campaignId, batchId, requestedBy, scheduledRecheck: true,
        processingOrigin: "dashboard", generalSyncRunId: runId
      });
      expect(result.reusedCount).toBe(0);
      expect(result.job?.total_items).toBe(1);
      const { rows } = await pool.query(
        `select processing_status, last_checked_at from campaign_batch_members where id = any($1::uuid[])`,
        [[changed.memberLinkId, moved.memberLinkId]]
      );
      expect(rows).toEqual(Array(2).fill({ processing_status: "pending", last_checked_at: null }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("conta somente o vinculo efetivamente atualizado apos aguardar uma reserva concorrente", async () => {
    const campaignId = await createCampaign();
    const sourceId = await createBatch(campaignId, "Origem");
    const batchId = await createBatch(campaignId, "Destino");
    const { memberLinkId } = await createMemberLink({ campaignId, batchId });
    const runId = await createScheduledRun();
    const pool = getDbPool();
    await pool.query(
      `with eligible as (
         insert into general_sync_run_eligible_links(run_id, member_link_id, batch_id, target_installment_ref_id)
         select $1, id, batch_id, target_installment_ref_id from campaign_batch_members where id = $2
         returning run_id, target_installment_ref_id
       )
       insert into general_sync_run_installments(run_id, target_installment_ref_id, source_batch_id)
       select run_id, target_installment_ref_id, $3 from eligible`, [runId, memberLinkId, sourceId]
    );
    const blocker = await pool.connect();
    const reader = await pool.connect();
    try {
      await blocker.query("begin");
      await blocker.query(
        "update campaign_batch_members set processing_status = 'processing' where id = $1", [memberLinkId]
      );
      await reader.query("begin isolation level read committed");
      const pid = (await reader.query("select pg_backend_pid() as pid")).rows[0].pid;
      const reuse = reuseSuccessfulGeneralSyncTargets(reader, { runId, batchId })
        .then(count => ({ count }), error => ({ error }));
      let waiting = false;
      const deadline = Date.now() + 2500;
      while (!waiting && Date.now() < deadline) {
        waiting = (await blocker.query(
          "select pg_backend_pid() = any(pg_blocking_pids($1)) as waiting", [pid]
        )).rows[0].waiting;
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await blocker.query("commit");
      const outcome = await reuse;
      if ("error" in outcome) throw outcome.error;
      expect(outcome.count).toBe(0);
      const state = await reader.query("select processing_status from campaign_batch_members where id = $1", [memberLinkId]);
      expect(state.rows[0].processing_status).toBe("processing");
    } finally {
      await blocker.query("rollback");
      await reader.query("rollback");
      blocker.release();
      reader.release();
    }
  });

  it("sincronizacao agendada conclui lote reaproveitado sem criar segundo job", async () => {
    const campaignId = await createCampaign();
    const batchId = await createBatch(campaignId, "Lote com job manual anterior");
    const member = await createMemberLink({ campaignId, batchId, processingStatus: "pending", paymentStatus: "unpaid" });
    const run = await createLocalGeneralSyncRun({
      campaignIds: [campaignId],
      batchIds: [],
      requestedBy,
      confirmationToken: `reuse-${randomUUID()}`
    });
    expect(run.created).toBe(true);
    const manual = await enqueueBatchJob({
      campaignId,
      batchId,
      requestedBy,
      processingOrigin: "manual",
      processingScope: "campaign"
    });
    expect(manual).not.toBeNull();

    await getDbPool().query(
      `update processing_jobs
          set status = 'completed',
              started_at = now() - interval '10 minutes',
              finished_at = now() - interval '1 minute',
              processed_items = 1,
              success_items = 1
        where id = $1::uuid`,
      [manual!.id]
    );
    await allowHistoricErpCheck(batchId);
    await getDbPool().query(
      `update campaign_batch_members
          set processing_status = 'completed',
              last_erp_status_at = now() - interval '5 minutes',
              next_check_at = now() + interval '50 minutes'
        where id = $1::uuid`,
      [member.memberLinkId]
    );
    const workerId = `reuse-test-${randomUUID()}`;
    await getDbPool().query(
      `update general_sync_runs
          set status = 'running', sync_mode = 'scheduled_recheck',
              locked_by = $2, started_at = now() - interval '20 minutes'
        where id = $1::uuid`,
      [run.run.id, workerId]
    );
    await getDbPool().query(
      `update general_sync_run_batches
          set status = 'waiting_active_job', waiting_job_id = $2::uuid
        where run_id = $1::uuid`,
      [run.run.id, manual!.id]
    );

    const reconciled = await reconcileClaimedLocalGeneralSyncRun({ runId: run.run.id, workerId });
    expect(reconciled.action).toBe("waiting_job_finished");
    const waitReference = await getDbPool().query<{ waiting_job_id: string; status: string }>(
      `select waiting_job_id, status
         from general_sync_run_batches
        where run_id = $1::uuid`,
      [run.run.id]
    );
    expect(waitReference.rows[0]).toMatchObject({
      waiting_job_id: manual!.id,
      status: "pending"
    });

    const advanced = await advanceClaimedLocalGeneralSyncRun({ runId: run.run.id, workerId });
    expect(advanced.action).toBe("batch_completed_no_job");

    const persisted = await getDbPool().query<{ reused_count: number; processed_count: number }>(
      `select reused_count, processed_count from general_sync_run_batches where run_id = $1::uuid`,
      [run.run.id]
    );
    expect(persisted.rows[0]).toMatchObject({ reused_count: 1, processed_count: 0 });
    const detail = await getGeneralSyncRun(run.run.id);
    expect(detail.reusedCount).toBe(1);
    expect(detail.processedCount).toBe(0);
    expect(detail.completedBatchCount).toBe(1);
    const jobs = await getDbPool().query<{ n: number }>(
      `select count(*)::int as n from processing_jobs where batch_id = $1::uuid`,
      [batchId]
    );
    expect(jobs.rows[0]?.n).toBe(1);
  });

  it("campanha: enfileira todos os lotes elegiveis mantendo escopo e prioridade", async () => {
    const campaignId = await createCampaign();
    const firstBatch = await createBatch(campaignId, "Lote campanha A");
    const secondBatch = await createBatch(campaignId, "Lote campanha B");
    await createMemberLink({ campaignId, batchId: firstBatch });
    await createMemberLink({ campaignId, batchId: secondBatch });
    await createMemberLink({ campaignId, batchId: secondBatch });

    const result = await enqueueCampaignJobs({
      campaignId,
      requestedBy,
      includeErrors: false,
      processingOrigin: "manual",
      processingScope: "campaign",
      processingPriority: PROCESSING_PRIORITIES.campaign
    });

    expect(result.found).toBe(true);
    expect(result.jobs).toHaveLength(2);
    expect(result.jobs.reduce((sum, job) => sum + job.total_items, 0)).toBe(3);
    expect(result.jobs.every((job) => job.processing_scope === "campaign")).toBe(true);
    expect(result.jobs.every((job) => job.processing_priority === PROCESSING_PRIORITIES.campaign)).toBe(true);
  });

  it("dashboard: cria uma onda fechada com campanhas, lotes e registros do escopo", async () => {
    const campaignId = await createCampaign("Dashboard regression");
    const firstBatch = await createBatch(campaignId, "Dashboard A");
    const secondBatch = await createBatch(campaignId, "Dashboard B");
    await createMemberLink({ campaignId, batchId: firstBatch });
    await createMemberLink({ campaignId, batchId: secondBatch });
    await createMemberLink({ campaignId, batchId: secondBatch });

    const confirmationToken = `ci-${randomUUID()}`;
    const result = await createLocalGeneralSyncRun({
      campaignIds: [campaignId],
      batchIds: [],
      requestedBy,
      confirmationToken
    });

    expect(result.created).toBe(true);

    const run = await getDbPool().query<{
      scope_type: string;
      campaign_count: number;
      batch_count: number;
      record_count: number;
      status: string;
    }>(
      `select scope_type, campaign_count, batch_count, record_count, status
         from general_sync_runs
        where request_key = $1`,
      [confirmationToken]
    );

    expect(run.rows[0]).toMatchObject({
      scope_type: "filtered",
      campaign_count: 1,
      batch_count: 2,
      record_count: 3,
      status: "queued"
    });
  });

  it("reprocessamento total de erros: inclui todos os erros nao pagos da campanha e ignora pagos", async () => {
    const campaignId = await createCampaign("Errors regression");
    const firstBatch = await createBatch(campaignId, "Errors A");
    const secondBatch = await createBatch(campaignId, "Errors B");

    const firstError = await createMemberLink({
      campaignId,
      batchId: firstBatch,
      processingStatus: "error",
      paymentStatus: "unpaid",
      lastError: "ERP_INVALID_RESPONSE"
    });
    const secondError = await createMemberLink({
      campaignId,
      batchId: secondBatch,
      processingStatus: "error",
      paymentStatus: "unpaid",
      lastError: "ERP_INVALID_RESPONSE"
    });
    await createMemberLink({
      campaignId,
      batchId: secondBatch,
      processingStatus: "error",
      paymentStatus: "paid",
      lastError: "erro legado ja pago"
    });

    const result = await enqueueCampaignJobs({
      campaignId,
      requestedBy,
      includeErrors: true,
      processingOrigin: "manual",
      processingScope: "campaign",
      processingPriority: PROCESSING_PRIORITIES.campaign
    });

    expect(result.found).toBe(true);
    expect(result.jobs).toHaveLength(2);
    expect(result.jobs.reduce((sum, job) => sum + job.total_items, 0)).toBe(2);
    expect(result.jobs.every((job) => job.include_errors)).toBe(true);

    const requested = await getDbPool().query<{ id: string }>(
      `select id
         from campaign_batch_members
        where id = any($1::uuid[])
          and error_reprocess_requested_at is not null
        order by id`,
      [[firstError.memberLinkId, secondError.memberLinkId]]
    );
    expect(requested.rows).toHaveLength(2);
  });
});
