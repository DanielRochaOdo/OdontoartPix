// Only these fixed identifiers enter the SQL. The ERP payload is always a bound
// parameter. The caller holds the link FOR UPDATE throughout this transaction.
function snapshotSql(
  table: "member_installments" | "member_plan_totals",
  key: "cod_parcela" | "plan_type",
  fields: readonly string[]
) {
  const columns = fields.join(", ");
  const qualified = (alias: string) => fields.map(name => `${alias}.${name}`).join(", ");
  // Triggers 023 and 033 must see the target even if this link is unchanged.
  // An intervening result from a different batch may have changed the canonical.
  const refreshTarget = key === "cod_parcela" ? "or trim(i.cod_parcela) = trim($3::text)" : "";
  return `
    with incoming as materialized (
      select ${key}, ${columns} from jsonb_populate_recordset(null::${table}, $2::jsonb)
    ), previous as materialized (
      select id, ${key}, ${columns} from ${table} where campaign_batch_member_id = $1::uuid
    ), removed as (
      delete from ${table} d using previous p
       where d.id = p.id and d.campaign_batch_member_id = $1::uuid
         and not exists (select 1 from incoming i where i.${key} = p.${key})
    )
    insert into ${table} (campaign_batch_member_id, ${key}, ${columns})
    select $1::uuid, i.${key}, ${qualified("i")}
      from incoming i left join previous p on p.${key} = i.${key}
     where p.id is null ${refreshTarget}
        or row(${qualified("p")}) is distinct from row(${qualified("i")})
    on conflict (campaign_batch_member_id, ${key}) do update
       set (${columns}, updated_at) = (${qualified("excluded")}, now())`;
}

export const SYNC_INSTALLMENTS_SQL = snapshotSql("member_installments", "cod_parcela", [
  "cod_usuario", "due_date_text", "installment_type", "boleto_code", "pix_code",
  "card_payment_link", "situation", "payment_description", "configured_payment_description",
  "payment_date_text", "paid_amount_cents", "base_amount_cents", "fine_amount_cents",
  "interest_amount_cents", "additional_amount_cents", "discount_amount_cents", "final_amount_cents",
  "plan_type", "observation"
]);

export const SYNC_PLAN_TOTALS_SQL = snapshotSql("member_plan_totals", "plan_type", [
  "installments_count", "total_amount_cents"
]);
