import { dbQuery } from "@/lib/db/pool";
import { buildPortfolioReport, reportToday, type PortfolioSource, type RecurrenceFilters,
  type RecurrenceReportData, type ReportScope } from "@/lib/portfolio-reports";

// A campanha e o lote precisam corresponder ao MESMO vínculo; cada parcela conta uma vez.
const SCOPED_SQL = `with links as materialized (
  select l.target_installment_ref_id, min(l.id::text) as link_id
  from campaign_batch_members l
  join campaigns c on c.id = l.campaign_id and c.deleted_at is null
  join campaign_batches b on b.id = l.batch_id and b.deleted_at is null
  where l.deleted_at is null and l.target_installment_ref_id is not null
    and (cardinality($1::uuid[]) = 0 or l.campaign_id = any($1::uuid[]))
    and (cardinality($2::uuid[]) = 0 or l.batch_id = any($2::uuid[]))
  group by l.target_installment_ref_id
), scoped as materialized (
  select t.*, m.name, m.external_user_code as code, links.link_id,
    public.portfolio_report_date_v1(t.due_date_text) as due,
    public.portfolio_report_date_v1(t.payment_date_text) as payment
  from links join member_target_installments t on t.id = links.target_installment_ref_id
  join members m on m.id = t.member_id and m.deleted_at is null
  where $3::text = 'all' or coalesce(nullif(t.installment_type, ''), 'sem-classificacao') = $3
)`;

export async function getPortfolioEvolution(scope: ReportScope, days: number, today = reportToday()) {
  const result = await dbQuery<{ source: PortfolioSource }>(`${SCOPED_SQL},
  observed as (
    select s.day, s.imported_cents,
      s.pending_cents - lag(s.pending_cents, 1, 0::bigint) over (partition by s.target_installment_id order by s.day) as pending_delta,
      s.agreed_cents - lag(s.agreed_cents, 1, 0::bigint) over (partition by s.target_installment_id order by s.day) as agreed_delta
    from public.portfolio_daily_balances s join scoped t on t.id = s.target_installment_id
    where s.day <= $4::date
  ), changes as (
    select day::text as date, sum(pending_delta) as pending, sum(agreed_delta) as agreed, sum(imported_cents) as imported
    from observed group by day
  ), payments as (
    select payment::text as date, sum(paid_amount_cents) as received, count(*)::int as count
    from scoped where paid_amount_cents > 0 and coalesce(payment_status, '') not in ('agreed', 'excluded')
      and payment between ($4::date - ($5::int - 1)) and $4::date
    group by payment
  )
  select jsonb_build_object(
    'startedOn', (select (started_at at time zone 'America/Fortaleza')::date::text from public.portfolio_history_settings where singleton),
    'installmentCount', (select count(*) from scoped),
    'partialBalance', (select coalesce(sum(pending_amount_cents) filter (where paid_amount_cents > 0 and pending_amount_cents > 0), 0) from scoped),
    'undatedReceived', (select coalesce(sum(paid_amount_cents) filter (where paid_amount_cents > 0 and payment is null and coalesce(payment_status, '') not in ('agreed', 'excluded')), 0) from scoped),
    'changes', coalesce((select jsonb_agg(to_jsonb(changes) order by date) from changes), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(to_jsonb(payments) order by date) from payments), '[]'::jsonb)
  ) as source`, [scope.campaigns, scope.batches, scope.plan, today, days]);
  const source = result.rows[0]?.source;
  if (!source?.startedOn) throw new Error("Histórico da carteira não inicializado.");
  return buildPortfolioReport(source, today, days);
}

export async function getLateRecurrence(filters: RecurrenceFilters, today = reportToday()): Promise<RecurrenceReportData> {
  const result = await dbQuery<{ report: Omit<RecurrenceReportData, "today" | "buckets"> & { bucketCounts: number[] } }>(`${SCOPED_SQL},
  eligible as materialized (
    select *,
      pending_amount_cents > 0 and due < $4::date as is_open,
      pending_amount_cents <= 0 and payment > due as is_late_paid,
      greatest(0, (case when pending_amount_cents > 0 then $4::date else payment end) - due) as delay
    from scoped
    where coalesce(payment_status, '') not in ('agreed', 'excluded')
      and due <= $4::date and ($5::date is null or due >= $5::date) and due <= $6::date
      and (pending_amount_cents > 0 or (payment_status = 'paid' and payment <= $4::date))
  ), members as materialized (
    select member_id as id, max(name) as name, max(code) as code, min(link_id) as link_id,
      count(*)::int as total, count(*) filter (where is_open or is_late_paid)::int as late,
      count(*) filter (where is_late_paid)::int as late_paid, count(*) filter (where is_open)::int as open,
      coalesce(sum(pending_amount_cents) filter (where is_open), 0) as pending
    from eligible group by member_id
  ), matched as materialized (
    select * from members where ($7::int is null or least(late, 3) = $7)
      and ($8::text = '' or strpos(lower(coalesce(name, '') || ' ' || coalesce(code, '')), lower($8)) > 0)
  ), paging as (
    select count(*)::int as total, least($9::int, greatest(0, (count(*)::int - 1) / 10)) as page from matched
  ), page_members as (
    select *, late::numeric / total * 100 as rate from matched
    order by late desc, late::numeric / total desc, name, id
    limit 10 offset (select page * 10 from paging)
  ), month_groups as (
    select to_char(due, 'YYYY-MM') as month, count(*) filter (where is_late_paid)::int as paid,
      count(*) filter (where is_open)::int as open from eligible group by to_char(due, 'YYYY-MM')
  ), member_details as (
    select p.id, p.name, p.code, '/associados/' || p.link_id as href, p.total, p.late,
      p.late_paid as "latePaid", p.open, p.pending, p.rate,
      coalesce((select jsonb_agg(jsonb_build_object(
        'id', e.id, 'installment', e.external_installment_code, 'type', e.installment_type,
        'due', e.due::text, 'payment', e.payment::text, 'amount', e.amount_cents, 'pending', e.pending_amount_cents,
        'late', e.is_open or e.is_late_paid, 'days', e.delay,
        'outcome', case when e.is_open then 'open' when e.is_late_paid then 'latePaid'
          when e.pending_amount_cents > 0 then 'dueToday' else 'onTime' end
        ) order by e.due desc, e.id) from (select * from eligible where member_id = p.id order by due desc, id limit 200) e), '[]'::jsonb) as items
    from page_members p
  )
  select jsonb_build_object(
    'memberCount', (select count(*) from members),
    'recurrent', (select count(*) from members where late >= 2),
    'rate', (select coalesce(100.0 * count(*) filter (where late >= 2) / nullif(count(*), 0), 0) from members),
    'latePaid', (select coalesce(sum(late_paid), 0) from members),
    'open', (select coalesce(sum(open), 0) from members),
    'bucketCounts', (select jsonb_agg((select count(*) from members where least(late, 3) = n) order by n) from generate_series(0, 3) n),
    'monthly', coalesce((select jsonb_agg(to_jsonb(month_groups) order by month) from month_groups), '[]'::jsonb),
    'matchedCount', (select total from paging), 'page', (select page from paging),
    'members', coalesce((select jsonb_agg(to_jsonb(member_details) order by late desc, rate desc, name, id) from member_details), '[]'::jsonb)
  ) as report`, [filters.campaigns, filters.batches, filters.plan, today, filters.from || null,
    filters.to, filters.bucket, filters.search, filters.page]);
  const { bucketCounts, ...report } = result.rows[0].report;
  return { ...report, today, buckets: ["Sem atraso", "1 parcela", "2 parcelas", "3 ou mais"].map((label, bucket) => ({ label, bucket, count: bucketCounts[bucket] })) };
}
