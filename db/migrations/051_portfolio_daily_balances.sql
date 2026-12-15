-- Saldo observado, sem reconstruir datas anteriores à ativação.
-- Não altera regras financeiras, fila, configuração ou frequência do worker.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

create table public.portfolio_history_settings (
  singleton boolean primary key default true check (singleton),
  started_at timestamptz not null default statement_timestamp()
);
insert into public.portfolio_history_settings(singleton) values (true);

create table public.portfolio_daily_balances (
  target_installment_id uuid not null references public.member_target_installments(id) on delete cascade,
  day date not null,
  pending_cents bigint not null check (pending_cents >= 0),
  agreed_cents bigint not null check (agreed_cents >= 0),
  imported_cents bigint not null default 0 check (imported_cents >= 0),
  recorded_at timestamptz not null default statement_timestamp(),
  primary key (target_installment_id, day)
);

create function public.track_portfolio_daily_balance_v1()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_agreed bigint;
  v_imported bigint := 0;
  v_at timestamptz := statement_timestamp();
begin
  v_agreed := case when new.payment_status = 'agreed'
    then greatest(new.amount_cents - coalesce(new.paid_amount_cents, 0), 0) else 0 end;
  if tg_op = 'UPDATE' then
    -- Leituras repetidas do ERP não geram escrita adicional no histórico.
    if old.pending_amount_cents = new.pending_amount_cents
      and (case when old.payment_status = 'agreed'
        then greatest(old.amount_cents - coalesce(old.paid_amount_cents, 0), 0) else 0 end) = v_agreed then
      return new;
    end if;
  else
    v_imported := new.amount_cents;
  end if;
  insert into public.portfolio_daily_balances
    (target_installment_id, day, pending_cents, agreed_cents, imported_cents, recorded_at)
  values (new.id, (v_at at time zone 'America/Fortaleza')::date,
    new.pending_amount_cents, v_agreed, v_imported, v_at)
  on conflict (target_installment_id, day) do update set
    pending_cents = excluded.pending_cents,
    agreed_cents = excluded.agreed_cents,
    recorded_at = excluded.recorded_at;
  return new;
end;
$$;
revoke all on function public.track_portfolio_daily_balance_v1() from public;

create trigger trg_track_portfolio_daily_balance
after insert or update of amount_cents, paid_amount_cents, pending_amount_cents, payment_status
on public.member_target_installments
for each row execute function public.track_portfolio_daily_balance_v1();

-- Ponto inicial real. Saldo anterior e entradas anteriores permanecem desconhecidos.
insert into public.portfolio_daily_balances
  (target_installment_id, day, pending_cents, agreed_cents)
select id, (statement_timestamp() at time zone 'America/Fortaleza')::date,
  pending_amount_cents,
  case when payment_status = 'agreed'
    then greatest(amount_cents - coalesce(paid_amount_cents, 0), 0) else 0 end
from public.member_target_installments;

-- Mesmos formatos do ERP já aceitos pelos relatórios, com validação de calendário.
create function public.portfolio_report_date_v1(value text)
returns date language plpgsql immutable strict parallel safe
set search_path = pg_catalog, public, pg_temp
as $$
declare parts text[]; y int; m int; d int;
begin
  parts := regexp_match(btrim(value), '^(\d{4})-(\d{2})-(\d{2})($|T| )');
  if parts is not null then
    y := parts[1]::int; m := parts[2]::int; d := parts[3]::int;
  else
    parts := regexp_match(btrim(value), '^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$');
    if parts is not null then
      y := parts[3]::int; m := parts[2]::int; d := parts[1]::int;
    else
      parts := regexp_match(btrim(value), '^(\d{1,2})/(\d{1,2})/(\d{2})$');
      if parts is null then return null; end if;
      y := parts[3]::int + case when parts[3]::int >= 70 then 1900 else 2000 end;
      m := parts[1]::int; d := parts[2]::int;
    end if;
  end if;
  if y < 1 or y > 9999 then return null; end if;
  return make_date(y, m, d);
exception when datetime_field_overflow or invalid_datetime_format then return null;
end;
$$;

revoke all on public.portfolio_daily_balances, public.portfolio_history_settings from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'odontoart_pix_app') then
    grant select on public.portfolio_daily_balances, public.portfolio_history_settings to odontoart_pix_app;
    grant execute on function public.portfolio_report_date_v1(text) to odontoart_pix_app;
  end if;
end $$;

insert into public.schema_migrations(version, name)
values (51, 'portfolio_daily_balances') on conflict (version) do nothing;
