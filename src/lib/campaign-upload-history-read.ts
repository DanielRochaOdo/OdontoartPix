import type { PoolClient, QueryResultRow } from "pg";
import { dbQuery } from "@/lib/db/pool";
import {
  HISTORY_PAGE_SIZE, type HistoryBatch, type HistoryUpload, type HistoryRow,
  type HistoryLink, type HistoryPage, type HistoryRowsPage, type HistoryRowFilters
} from "@/lib/campaign-upload-history-types";

function query<T extends QueryResultRow>(client: PoolClient | undefined, sql: string, values: unknown[]) {
  return client ? client.query<T>(sql, values) : dbQuery<T>(sql, values);
}

// A lot is identified by ID, not by a name shared with another campaign.
// Historical names are used only if the destination no longer exists.
const BATCHES = `
  with latest as (
    select distinct on (batch_id) batch_id, campaign_id, campaign_name, batch_name,
           created_at, row_count, count(*) over(partition by batch_id)::int as upload_count
      from campaign_import_uploads
     order by batch_id, created_at desc, id desc
  ), active as (
    select b.id, b.campaign_id, c.name as campaign_name, b.name as batch_name,
           b.created_at, b.total_records
      from campaign_batches b
      join campaigns c on c.id = b.campaign_id and c.deleted_at is null
     where b.deleted_at is null
  ), batches as (
    select coalesce(a.id, h.batch_id) as id,
           coalesce(a.campaign_id, h.campaign_id) as campaign_id,
           coalesce(a.campaign_name, h.campaign_name) as campaign_name,
           coalesce(a.batch_name, h.batch_name) as batch_name,
           (a.id is not null) as active,
           coalesce(h.created_at, a.created_at) as latest_at,
           coalesce(a.total_records, h.row_count, 0)::int as records,
           coalesce(h.upload_count, 0)::int as upload_count
      from active a full join latest h on h.batch_id = a.id
  )`;

export async function listHistoryBatches(filters: {
  campaign: string; batch: string; from?: string; to?: string; page: number
}, client?: PoolClient): Promise<HistoryPage<HistoryBatch>> {
  const result = await query<HistoryPage<HistoryBatch>>(client, BATCHES + `,
    filtered as (
      select * from batches
       where strpos(lower(campaign_name), lower($1)) > 0 or $1 = ''
    ), matched as (
      select * from filtered
       where ($2 = '' or strpos(lower(batch_name), lower($2)) > 0)
         and ($3::date is null or latest_at >= ($3::date::timestamp at time zone 'America/Fortaleza'))
         and ($4::date is null or latest_at < (($4::date + 1)::timestamp at time zone 'America/Fortaleza'))
    ), page as (
      select * from matched order by latest_at desc, id desc limit $5 offset $6
    )
    select (select count(*)::int from matched) as total,
           coalesce((select jsonb_agg(to_jsonb(p) order by p.latest_at desc, p.id desc) from page p), '[]') as rows`,
    [filters.campaign, filters.batch, filters.from ?? null, filters.to ?? null, HISTORY_PAGE_SIZE, (filters.page - 1) * HISTORY_PAGE_SIZE]);
  return result.rows[0];
}

export async function getHistoryBatch(batchId: string, page: number, client?: PoolClient) {
  const batch = (await query<HistoryBatch>(client, BATCHES + ` select * from batches where id = $1::uuid`, [batchId])).rows[0];
  if (!batch) return null;
  const uploads = (await query<HistoryPage<HistoryUpload>>(client, `
    with page as (
      select id, created_at, uploaded_by_name, row_count, imported_count, batch_name, campaign_name
        from campaign_import_uploads where batch_id = $1::uuid
       order by created_at desc, id desc limit $2 offset $3
    )
    select (select count(*)::int from campaign_import_uploads where batch_id = $1::uuid) as total,
           coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc, p.id desc) from page p), '[]') as rows`,
    [batchId, HISTORY_PAGE_SIZE, (page - 1) * HISTORY_PAGE_SIZE])).rows[0];
  return { batch, uploads };
}

// Unresolved historical rows can acquire an identity later, but an existing
// historical reference must never be rebound to a different obligation.
const HISTORY_TARGET = `
  left join lateral (
    select (array_agg(t.id))[1] as id
      from (
        select t.id from member_target_installments t
         where r.member_id is not null and t.member_id = r.member_id
           and t.external_installment_code = r.installment_code
        union all
        select t.id from members m
        join member_target_installments t on t.member_id = m.id
         where r.member_id is null and m.deleted_at is null
           and m.external_user_code = r.associated_code
           and t.external_installment_code = r.installment_code
        limit 2
      ) t
    having count(*) = 1
  ) resolved on r.target_ref_id is null
  left join member_target_installments canonical
    on canonical.id = coalesce(r.target_ref_id, resolved.id)`;

const ARCHIVE_SOURCE = `
  select r.id, r.ordinal, r.source_line, r.source_fields, r.imported, r.reason,
         canonical.id as target_id, canonical.payment_status,
         canonical.pending_amount_cents::float8 as pending_amount_cents
    from campaign_import_upload_rows r
    join campaign_import_uploads u on u.id = r.upload_id
    ` + HISTORY_TARGET + `
   where u.batch_id = $1::uuid and u.id = $2::uuid`;

const LIVE_SOURCE = `
  select cbm.id, null::integer as ordinal, null::integer as source_line,
         jsonb_build_object(
           'name', coalesce(m.name, ''), 'associatedCode', coalesce(m.external_user_code, ''),
           'installmentCode', coalesce(cbm.target_installment_id, ''),
           'amount', replace(round(coalesce(canonical.amount_cents, cbm.installment_amount_cents)::numeric / 100, 2)::text, '.', ','),
           'cpf', case when m.cpf like 'codigo:%' then '' else coalesce(m.cpf, '') end,
           'dueDate', coalesce(canonical.due_date_text, cbm.due_date_text, ''),
           'type', case canonical.installment_type when 'clinico' then 'Clínico' when 'orto' then 'Orto' else '' end
         ) as source_fields, null::boolean as imported, null::text as reason,
         canonical.id as target_id, canonical.payment_status,
         canonical.pending_amount_cents::float8 as pending_amount_cents
    from campaign_batch_members cbm
    join campaign_batches b on b.id = cbm.batch_id and b.deleted_at is null
    join campaigns c on c.id = b.campaign_id and c.deleted_at is null
    join members m on m.id = cbm.member_id and m.deleted_at is null
    left join member_target_installments canonical on canonical.id = cbm.target_installment_ref_id
   where cbm.batch_id = $1::uuid and cbm.deleted_at is null and $2::uuid is null`;

// Uses the existing partial target_ref index. The origin is excluded by ID,
// and campaign/batch soft-deletions are respected even for old receipts.
const OTHER_LINKS = `
    from campaign_batch_members cbm
    join campaign_batches b on b.id = cbm.batch_id and b.deleted_at is null
    join campaigns c on c.id = b.campaign_id and c.deleted_at is null
   where cbm.deleted_at is null
     and cbm.batch_id <> $1::uuid`;

async function validSource(batchId: string, uploadId: string | undefined, client?: PoolClient) {
  if (uploadId) {
    return (await query(client, `select 1 from campaign_import_uploads where batch_id=$1::uuid and id=$2::uuid`, [batchId, uploadId])).rows.length > 0;
  }
  return (await query(client, `select 1 from campaign_batches b join campaigns c on c.id=b.campaign_id
      where b.id=$1::uuid and b.deleted_at is null and c.deleted_at is null`, [batchId])).rows.length > 0;
}

export async function listHistoryRows(filters: HistoryRowFilters, client?: PoolClient): Promise<HistoryRowsPage | null> {
  if (!await validSource(filters.batchId, filters.uploadId, client)) return null;
  const source = filters.uploadId ? ARCHIVE_SOURCE : LIVE_SOURCE;
  const result = await query<HistoryRowsPage>(client, `
    with source as (` + source + `), filtered as materialized (
      select s.* from source s
       where ($3 = '' or strpos(lower(concat_ws(' ',
              s.source_fields->>'name', s.source_fields->>'associatedCode',
              s.source_fields->>'installmentCode', s.source_fields->>'cpf')), lower($3)) > 0)
         and ($4 = 'all' or ($4 = 'yes' and s.payment_status = 'paid')
              or ($4 = 'no' and s.payment_status is distinct from 'paid'))
         and case when $5 = 'all' then true
                  when $5 = 'yes' then exists (select 1 ` + OTHER_LINKS + ` and cbm.target_installment_ref_id = s.target_id)
                  else not exists (select 1 ` + OTHER_LINKS + ` and cbm.target_installment_ref_id = s.target_id)
             end
    ), page as (
      select * from filtered
       order by ordinal nulls last, id limit $6 offset $7
    ), decorated as (
      select p.id, p.ordinal, p.source_line, p.source_fields, p.imported, p.reason,
             p.payment_status, p.pending_amount_cents,
             (select count(distinct cbm.batch_id)::int ` + OTHER_LINKS + `
                and cbm.target_installment_ref_id = p.target_id) as other_count
        from page p
    )
    select count(*)::int as total,
           count(*) filter (where payment_status = 'paid')::int as paid,
           count(*) filter (where payment_status is distinct from 'paid')::int as not_confirmed,
           count(*) filter (where payment_status is null)::int as unknown,
           coalesce((select jsonb_agg(to_jsonb(d) order by d.ordinal nulls last, d.id) from decorated d), '[]') as rows
      from filtered`,
    [filters.batchId, filters.uploadId ?? null, filters.search, filters.paid, filters.other, HISTORY_PAGE_SIZE, (filters.page - 1) * HISTORY_PAGE_SIZE]);
  return result.rows[0];
}

export async function getHistoryOtherLots(batchId: string, uploadId: string | undefined, rowId: string, client?: PoolClient): Promise<HistoryLink[] | null> {
  // Do not take a canonical ID from the browser. Resolve only the requested
  // row within its selected source and batch.
  const source = uploadId ? ARCHIVE_SOURCE : LIVE_SOURCE;
  const result = await query<{ found: boolean; links: HistoryLink[] }>(client, `
    with source as (` + source + `), selected as (
      select target_id from source where id = $3::uuid
    ), links as (
      select distinct c.id as campaign_id, c.name as campaign_name, b.id as batch_id, b.name as batch_name
        ` + OTHER_LINKS + `
        and cbm.target_installment_ref_id = (select target_id from selected)
    )
    select exists(select 1 from selected) as found,
           coalesce((select jsonb_agg(to_jsonb(l) order by l.campaign_name, l.batch_name, l.batch_id) from links l), '[]') as links`,
    [batchId, uploadId ?? null, rowId]);
  return result.rows[0].found ? result.rows[0].links : null;
}
