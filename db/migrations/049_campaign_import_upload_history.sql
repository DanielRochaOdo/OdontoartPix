-- Additive archive. No financial table, worker, trigger or backfill is changed.
-- Destination and canonical IDs are historical references, deliberately without
-- operational FKs: deleting a batch must not delete the upload receipt.
create table campaign_import_uploads (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null,
  batch_id uuid not null,
  campaign_name text not null,
  batch_name text not null,
  uploaded_by uuid not null,
  uploaded_by_name text not null,
  created_at timestamptz not null default now(),
  row_count integer not null check (row_count > 0),
  imported_count integer not null check (imported_count between 0 and row_count)
);
create index campaign_import_uploads_batch_created_idx
  on campaign_import_uploads(batch_id, created_at desc, id desc);

create table campaign_import_upload_rows (
  id uuid primary key default gen_random_uuid(),
  upload_id uuid not null references campaign_import_uploads(id) on delete cascade,
  ordinal integer not null check (ordinal > 0),
  source_line integer not null check (source_line > 0),
  source_fields jsonb not null check (jsonb_typeof(source_fields) = 'object'),
  associated_code text,
  installment_code text,
  member_id uuid,
  target_ref_id uuid,
  imported boolean not null,
  reason text,
  constraint campaign_import_upload_rows_order_unique unique(upload_id, ordinal),
  check ((imported and reason is null) or (not imported and reason is not null))
);

insert into schema_migrations(version, name)
values (49, 'campaign_import_upload_history')
on conflict (version) do nothing;
