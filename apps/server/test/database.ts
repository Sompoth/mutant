import type { RankedSettings } from '@mutant-io/game-config'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectDatabase, localDatabase } from '../src/progression/schema.js'
import { PostgresProgress } from '../src/progression/postgres.js'
import { ProgressionService } from '../src/progression/service.js'

/** Isolate each integration suite in a newly created schema, including its catalog and ledger. */
export async function testDatabase(now?: () => Date, rankedSettings?: RankedSettings) {
  const url = process.env.TEST_DATABASE_URL || localDatabase
  const schema = 'test_' + randomUUID().replaceAll('-', '')
  const admin = connectDatabase(url)
  await admin`create schema ${admin(schema)}`
  const sql = connectDatabase(url, schema)
  const repo = new PostgresProgress(sql, now, rankedSettings)
  const directory = await mkdtemp(join(tmpdir(), 'mutant-receipts-'))
  const service = new ProgressionService(repo, directory, false)
  await repo.ready()
  return {
    repo,
    sql,
    service,
    directory,
    /** Connection details, for a child process that must use the same isolated schema. */
    url,
    schema,
    async close() {
      await service.outbox.close()
      await sql.end()
      await admin`drop schema ${admin(schema)} cascade`
      await admin.end()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

/** Removes exactly what migration 18 added, so an upgrade test can start from version 17. */
export async function dropPaymentSchema(sql: import('postgres').Sql) {
  // Migration 23's paid membership periods reference orders.
  // Migrations 23 and 24 reference orders and grants.
  await sql`drop table if exists payment_fees, refund_requests, purchase_restrictions, payment_support_cases, economy_reversals`
  await sql`drop table if exists subscription_periods`
  await sql`delete from schema_versions where version in (23,24,25)`
  await sql`drop view commercial_entitlements`
  await sql`drop table payment_reconciliations, payment_subscriptions, payment_disputes, payment_refunds, purchase_fulfillments,
    payment_events, payment_attempts, payment_orders, payment_customers, commercial_price_mappings,
    commercial_product_changes, commercial_products`
  await sql`delete from schema_versions where version in (18,19,20)`
}
/** Removes exactly what migration 15 adds, so upgrade tests can start from version 14. */
/** Removes exactly what migration 16 added, so an upgrade test can start from an older schema. */
export async function dropEventSchema(sql: import('postgres').Sql) {
  const { earnedDesigns } = await import('@mutant-io/game-config')
  // Payment orders reference seasons and grants that older-schema tests remove.
  await dropPaymentSchema(sql)
  await sql`drop table seasonal_event_claims, seasonal_events, ranked_season_rewards, ranked_season_settlements`
  await sql`alter table life_receipts drop column gold, drop column boss_hits, drop column void_seconds`
  await sql`delete from cosmetic_catalog where id in ${sql(earnedDesigns.map((d) => d.id))}`
  await sql`delete from schema_versions where version=16`
}
/** Removes migrations 16 and 15. */
export async function dropShopSchema(sql: import('postgres').Sql) {
  const { shopDesigns } = await import('@mutant-io/game-config')
  await dropEventSchema(sql)
  await sql`drop table storefront_collections, balance_adjustments, purchase_refunds, cosmetic_purchases`
  await sql`delete from cosmetic_catalog where id in ${sql(shopDesigns.map((d) => d.id))}`
  await sql`alter table cosmetic_catalog drop constraint cosmetic_catalog_currency_check`
  await sql`alter table cosmetic_catalog add constraint cosmetic_catalog_currency_check check (currency in ('coins','pass'))`
  await sql`delete from schema_versions where version=15`
}
