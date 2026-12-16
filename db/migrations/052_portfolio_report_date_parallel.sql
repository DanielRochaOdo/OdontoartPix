-- O bloco EXCEPTION da 051 abre uma subtransação, mesmo para datas válidas.
-- O PostgreSQL não permite isso durante a execução paralela de um relatório.
set local lock_timeout = '5s';
do $$
begin
  if not pg_try_advisory_xact_lock(2026082401::bigint) then
    raise exception '052: outra migration em andamento';
  end if;
  if (select count(*) from public.schema_migrations where version between 1 and 51) <> 51
     or (select max(version) from public.schema_migrations) <> 51 then
    raise exception '052: esperado schema 51 completo';
  end if;
end $$;

create or replace function public.portfolio_report_date_v1(value text)
returns date language plpgsql immutable strict parallel safe
set search_path = pg_catalog, public, pg_temp
as $$
declare
  parts text[];
  y int;
  m int;
  d int;
  parsed date;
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
  if y < 1 or m not between 1 and 12 or d not between 1 and 31 then return null; end if;
  -- Partir do dia 1 também valida fevereiro bissexto sem lançar exceções.
  parsed := make_date(y, m, 1) + (d - 1);
  if extract(month from parsed) <> m then return null; end if;
  return parsed;
end;
$$;

insert into public.schema_migrations(version, name)
values (52, 'portfolio_report_date_parallel');
