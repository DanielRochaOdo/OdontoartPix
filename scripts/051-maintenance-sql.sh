#!/usr/bin/env bash
# Emit SQL only. The deploy executes the complete file with psql -1 and ON_ERROR_STOP.
set -euo pipefail
BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIGRATION="${BASE}/db/migrations/051_portfolio_daily_balances.sql"
test -s "${MIGRATION}"

cat <<'SQL'
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
DO $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(2026082401::bigint) THEN
    RAISE EXCEPTION '051: outra migration esta em andamento';
  END IF;
  IF NOT pg_try_advisory_xact_lock(17483621,20260821) THEN
    RAISE EXCEPTION '051: worker ou exclusao em andamento; aguarde o termino';
  END IF;
  IF (SELECT count(*) FROM public.schema_migrations WHERE version BETWEEN 1 AND 50) <> 50
     OR (SELECT max(version) FROM public.schema_migrations) <> 50 THEN
    RAISE EXCEPTION '051: esperado schema 50 completo; conferir migrations antes de continuar';
  END IF;
  IF EXISTS (SELECT 1 FROM public.general_sync_runs WHERE status IN ('queued','running','paused','cancelling'))
     OR EXISTS (SELECT 1 FROM public.processing_jobs WHERE status IN ('queued','running','deferred')) THEN
    RAISE EXCEPTION '051: existem sincronizacoes ou jobs pendentes; aguarde o termino';
  END IF;
END $$;
SQL
cat "${MIGRATION}"
cat <<'SQL'

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=51)
     OR NOT EXISTS (SELECT 1 FROM public.portfolio_history_settings WHERE singleton)
     OR EXISTS (
       SELECT 1 FROM public.member_target_installments t
       LEFT JOIN public.portfolio_daily_balances s ON s.target_installment_id=t.id
       WHERE s.target_installment_id IS NULL
         OR s.pending_cents IS DISTINCT FROM t.pending_amount_cents
         OR s.agreed_cents IS DISTINCT FROM (CASE WHEN t.payment_status='agreed'
           THEN greatest(t.amount_cents-coalesce(t.paid_amount_cents,0),0) ELSE 0 END)
         OR s.imported_cents <> 0
     ) THEN
    RAISE EXCEPTION '051: saldo inicial divergente; migration revertida';
  END IF;
END $$;
SQL
