// Read-only payment and economy aggregates inside the live game image (`node - < this file`).
// It prints counts only: no account identifiers, emails, provider references or credentials.
import { connectDatabase, reconcile } from '/app/apps/server/dist/progression/schema.js'

const sql = connectDatabase()
try {
  const [version] = await sql`select max(version)::int as version from schema_versions`
  const [accounts] = await sql`select count(*)::int as profiles,
      coalesce(sum(coins),0)::bigint as coins, coalesce(sum(crystals),0)::bigint as crystals
    from profiles where closed_at is null`
  const [inventory] = await sql`select count(*)::int as rows from inventory`
  const ledger = await reconcile(sql)
  const payments =
    version.version >= 18
      ? (
          await sql`select
          (select count(*) from payment_orders)::int as orders,
          (select count(*) from payment_orders where mode='live')::int as live_orders,
          (select count(*) from payment_orders where status in ('fulfilled','refunded','disputed','charged-back','review') and paid_at is null)::int as paid_without_payment,
          (select count(*) from payment_orders o where o.status='fulfilled' and o.subscription is null
            and not exists(select 1 from purchase_fulfillments f where f.order_id=o.id))::int as fulfilled_without_record,
          (select count(*) from payment_orders where status='paid')::int as paid_awaiting_fulfillment,
          (select count(*) from payment_events where state='pending')::int as pending_events`
        )[0]
      : null
  console.log(
    JSON.stringify({
      schema: version.version,
      openProfiles: accounts.profiles,
      coinsHeld: Number(accounts.coins),
      crystalsHeld: Number(accounts.crystals),
      inventoryRows: inventory.rows,
      ledgerMismatches: ledger.length,
      payments,
      paymentsEnabled: process.env.PAYMENTS_ENABLED === 'true',
      paymentMode: process.env.PAYMENTS_ENABLED === 'true' ? process.env.PAYMENT_MODE : null,
      checkoutEnabled: process.env.PAYMENT_CHECKOUT_ENABLED !== 'false',
    }),
  )
} finally {
  await sql.end()
}
