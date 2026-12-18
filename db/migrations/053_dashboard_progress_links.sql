-- Keep only structural membership here. Payment, batch and campaign status
-- and the successful consultations for a run are read directly at query time.
set local lock_timeout = '5s';
set local statement_timeout = '120s';
do $$
begin
  if not pg_try_advisory_xact_lock(2026082401::bigint) then
    raise exception '053: outra migration em andamento';
  end if;
  if not pg_try_advisory_xact_lock(17483621, 20260821) then
    raise exception '053: worker ou exclusao em andamento, aguarde o termino';
  end if;
  if (select count(*) from public.schema_migrations where version between 1 and 52) <> 52
     or (select max(version) from public.schema_migrations) <> 52 then
    raise exception '053: esperado schema 52 completo';
  end if;
end $$;

-- Block writers, not readers, until both the initial set and triggers commit.
lock table public.campaign_batch_members in share row exclusive mode;

create table public.dashboard_progress_links (
  target_installment_ref_id uuid primary key,
  batch_ids uuid[] not null
);

-- The partial unique index from 023 guarantees one live link per pair.
insert into public.dashboard_progress_links (target_installment_ref_id, batch_ids)
select target_installment_ref_id, array_agg(batch_id)
  from public.campaign_batch_members
 where deleted_at is null and target_installment_ref_id is not null
 group by target_installment_ref_id;

create function public.track_dashboard_progress_links_v1()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  remaining integer;
begin
  if tg_op = 'TRUNCATE' then
    truncate table public.dashboard_progress_links;
    return null;
  end if;

  -- Mutate the locked row, never rebuild it from a snapshot of other links.
  -- Concurrent changes in different batches of the same target must compose.
  if tg_op <> 'INSERT' and old.deleted_at is null and old.target_installment_ref_id is not null then
    update public.dashboard_progress_links
       set batch_ids = array_remove(batch_ids, old.batch_id)
     where target_installment_ref_id = old.target_installment_ref_id
       and old.batch_id = any(batch_ids)
     returning cardinality(batch_ids) into remaining;
    if not found then
      raise exception '053: vinculo ausente no progresso, parcela %, lote %', old.target_installment_ref_id, old.batch_id
        using errcode = '23514';
    end if;
    if remaining = 0 then
      delete from public.dashboard_progress_links where target_installment_ref_id = old.target_installment_ref_id;
    end if;
  end if;

  if tg_op <> 'DELETE' and new.deleted_at is null and new.target_installment_ref_id is not null then
    insert into public.dashboard_progress_links as links (target_installment_ref_id, batch_ids)
    values (new.target_installment_ref_id, array[new.batch_id])
    on conflict (target_installment_ref_id) do update
       set batch_ids = array_append(links.batch_ids, new.batch_id)
     where not (new.batch_id = any(links.batch_ids));
    if not found then
      raise exception '053: vinculo duplicado no progresso, parcela %, lote %', new.target_installment_ref_id, new.batch_id
        using errcode = '23514';
    end if;
  end if;
  return null;
end;
$$;

revoke all on function public.track_dashboard_progress_links_v1() from public;
revoke all on public.dashboard_progress_links from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'odontoart_pix_app') then
    revoke all on public.dashboard_progress_links from odontoart_pix_app;
    revoke all on function public.track_dashboard_progress_links_v1() from odontoart_pix_app;
    grant select on public.dashboard_progress_links to odontoart_pix_app;
    if has_table_privilege('odontoart_pix_app', 'public.dashboard_progress_links', 'INSERT,UPDATE,DELETE,TRUNCATE')
       or has_function_privilege('odontoart_pix_app', 'public.track_dashboard_progress_links_v1()', 'EXECUTE') then
      raise exception '053: odontoart_pix_app herda privilegios administrativos no progresso, revise os papeis concedidos'
        using errcode = '42501';
    end if;
  end if;
end $$;

create trigger trg_dashboard_progress_link
after insert or delete on public.campaign_batch_members
for each row execute function public.track_dashboard_progress_links_v1();

-- A BEFORE trigger can bind a new target even when its UUID is absent from
-- the SET list. Check the resulting pair without queueing operational updates.
create trigger trg_dashboard_progress_link_change
after update on public.campaign_batch_members
for each row when (
  (old.deleted_at is null) <> (new.deleted_at is null)
  or old.target_installment_ref_id is distinct from new.target_installment_ref_id
  or old.batch_id is distinct from new.batch_id
) execute function public.track_dashboard_progress_links_v1();

create trigger trg_dashboard_progress_links_truncate
after truncate on public.campaign_batch_members
for each statement execute function public.track_dashboard_progress_links_v1();

analyze public.dashboard_progress_links;
insert into public.schema_migrations(version, name) values (53, 'dashboard_progress_links');
