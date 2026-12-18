-- A fila é consultada por lote e estado. A 004 cobre também as retentativas
-- e a 050-A, quando instalada, continua ordenando as reservas por prioridade.
set local lock_timeout = '5s';
set local statement_timeout = '120s';
do $$
begin
  if not pg_try_advisory_xact_lock(2026082401::bigint) then
    raise exception '054: outra migration em andamento';
  end if;
  if not pg_try_advisory_xact_lock(17483621, 20260821) then
    raise exception '054: worker ou exclusao em andamento, aguarde o termino';
  end if;
  if (select count(*) from public.schema_migrations where version between 1 and 53) <> 53
     or (select max(version) from public.schema_migrations) <> 53 then
    raise exception '054: esperado schema 53 completo';
  end if;
  if not exists (
    select 1 from pg_index i
     where i.indrelid = 'public.campaign_batch_members'::regclass
       and i.indexrelid = 'public.campaign_batch_members_retry_queue_idx'::regclass
       and i.indisvalid and i.indisready and i.indislive
       and pg_get_indexdef(i.indexrelid) =
         'CREATE INDEX campaign_batch_members_retry_queue_idx ON public.campaign_batch_members USING btree (batch_id, processing_status, next_retry_at, next_check_at, created_at) WHERE (deleted_at IS NULL)'
  ) then
    raise exception '054: indice de fila da migration 004 ausente, invalido ou divergente';
  end if;
end $$;

-- Evita manter três índices extras em toda reserva, propagação e rechecagem.
-- As buscas por next_check_at usam o escopo do lote. A 004 mantém inclusive
-- os vínculos pagos que o índice parcial da 005 não cobria.
drop index public.campaign_batch_members_next_check_idx,
           public.campaign_batch_members_claimable_idx,
           public.campaign_batch_members_local_claim_idx;

-- Mantém as regras financeiras da 031. Durante a propagação para vários lotes
-- o mesmo alvo já pode ter recebido a data e o carimbo desta transação.
create or replace function public.bind_campaign_batch_member_target_v1()
returns trigger
language plpgsql
as $$
declare
  v_code text;
  v_amount bigint;
  v_paid bigint;
  v_pending bigint;
  v_target member_target_installments%rowtype;
begin
  v_code := nullif(trim(new.target_installment_id), '');
  if v_code is null then
    return new;
  end if;

  new.target_installment_id := v_code;
  v_amount := greatest(coalesce(new.installment_amount_cents, 0), 0);
  v_paid := greatest(coalesce(new.payment_amount_cents, 0), 0);
  v_pending := case
    when new.payment_status in ('agreed', 'excluded') then 0
    when new.payment_status = 'paid' and new.payment_status_source = 'erp_explicit'
      then greatest(v_amount - v_paid, 0)
    else greatest(coalesce(new.total_pending_amount_cents, 0), 0)
  end;

  insert into member_target_installments(
    member_id,
    external_installment_code,
    due_date_text,
    amount_cents,
    paid_amount_cents,
    pending_amount_cents,
    payment_status,
    payment_status_source,
    amount_source,
    financial_observed_at
  ) values (
    new.member_id,
    v_code,
    new.due_date_text,
    v_amount,
    case when new.payment_status in ('agreed', 'excluded') then 0 else v_paid end,
    v_pending,
    new.payment_status,
    new.payment_status_source,
    'import',
    coalesce(new.last_erp_status_at, new.last_checked_at, new.updated_at, now())
  )
  on conflict (member_id, external_installment_code)
  do update set
    due_date_text = coalesce(member_target_installments.due_date_text, excluded.due_date_text),
    updated_at = now()
  where member_target_installments.updated_at is distinct from now()
     or (member_target_installments.due_date_text is null and excluded.due_date_text is not null)
  returning * into v_target;

  -- ON CONFLICT mantém o bloqueio mesmo se o WHERE evitar a escrita. Nesse
  -- caso RETURNING não devolve a linha. Exigir exatamente a mesma chave.
  if not found then
    select * into strict v_target
      from member_target_installments
     where member_id = new.member_id and external_installment_code = v_code;
  end if;

  new.target_installment_ref_id := v_target.id;
  new.installment_amount_cents := v_target.amount_cents;

  if v_target.payment_status is not null or v_target.last_erp_status_at is not null then
    new.payment_amount_cents := coalesce(v_target.paid_amount_cents, 0);
    new.total_pending_amount_cents := v_target.pending_amount_cents;
    new.payment_status := v_target.payment_status;
    new.payment_status_source := v_target.payment_status_source;
    new.last_erp_status_at := v_target.last_erp_status_at;
  end if;

  if v_target.payment_status in ('paid', 'agreed', 'excluded') then
    new.processing_status := 'completed';
    new.processing_attempts := 0;
    new.stale_reclaim_count := 0;
    new.next_check_at := null;
    new.next_retry_at := null;
    new.processing_owner := null;
    new.processing_started_at := null;
    new.processing_heartbeat_at := null;
    new.claim_token := null;
    new.claimed_at := null;
    new.error_reprocess_requested_at := null;
    new.processing_error_code := null;
    new.last_error := null;
  end if;

  return new;
end;
$$;

insert into public.schema_migrations(version, name)
values (54, 'reduce_sync_link_writes')
on conflict (version) do nothing;
