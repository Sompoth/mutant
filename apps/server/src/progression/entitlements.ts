import type { Sql, TransactionSql } from 'postgres'
import { premiumPassProduct } from '@mutant-io/game-config'
import { AccountError } from './contracts.js'
import { premiumGrantable } from './battle-pass.js'
import { seasonById } from './season-calendar.js'
/** Trusted fulfillment boundary for future products. Each upstream event owns one immutable grant. */
export interface EntitlementGrant {
  source: string
  account: string
  product: string
  startsAt: Date
  endsAt: Date | null
  reason: string
}
export async function recordEntitlement(sql: Sql, grant: EntitlementGrant) {
  return sql.begin((tx) => recordEntitlementIn(tx, grant))
}
/** As `recordEntitlement`, inside the caller's transaction. Locks the profile row. */
export async function recordEntitlementIn(tx: TransactionSql, grant: EntitlementGrant) {
  if (
    !/^[a-z0-9][a-z0-9._-]{1,79}$/.test(grant.product) ||
    !grant.reason.trim() ||
    grant.reason.length > 100
  )
    throw new AccountError(400, 'Invalid entitlement.')
  const [account] =
    await tx`select id from profiles where id=${grant.account} and closed_at is null for update`
  if (!account) throw new AccountError(404, 'Account unavailable.')
  const saved =
    await tx`insert into entitlement_grants(source,account,product,starts_at,ends_at,reason) values
 (${grant.source},${grant.account},${grant.product},${grant.startsAt},${grant.endsAt},${grant.reason}) on conflict(source) do nothing returning source`
  if (saved.length) return true
  const [same] =
    await tx`select 1 from entitlement_grants where source=${grant.source} and account=${grant.account} and product=${grant.product} and starts_at=${grant.startsAt} and ends_at is not distinct from ${grant.endsAt} and reason=${grant.reason}`
  if (!same) throw new AccountError(409, 'Fulfillment event conflicts with a recorded grant.')
  return false
}

/**
 * Stage 11 fulfillment boundary for the premium Battle Pass. `source` is the payment provider's
 * event UUID, so a redelivered event records nothing new. Premium belongs to one account and one
 * season, may be fulfilled from the season's announcement until its end, and unlocks every tier
 * the account has already reached.
 */
export interface PremiumPassFulfillment {
  source: string
  account: string
  season: string
  at: Date
  reason: string
}
export async function grantPremiumPass(sql: Sql, f: PremiumPassFulfillment) {
  return sql.begin((tx) => grantPremiumPassIn(tx, f))
}
/** As `grantPremiumPass`, inside the caller's transaction. */
export async function grantPremiumPassIn(tx: TransactionSql, f: PremiumPassFulfillment) {
  const product = premiumPassProduct(f.season)
  const [seen] = await tx`select 1 from entitlement_grants where source=${f.source}`
  if (!seen) {
    const s = await seasonById(tx, f.season)
    if (!s) throw new AccountError(404, 'Unknown season.')
    if (!premiumGrantable(s, f.at))
      throw new AccountError(
        409,
        'Premium is only available while the season is announced or running.',
      )
  }
  return recordEntitlementIn(tx, {
    source: f.source,
    account: f.account,
    product,
    startsAt: f.at,
    endsAt: null,
    reason: f.reason,
  })
}
/**
 * A refund or chargeback revokes a grant from `at`. Rewards claimed before then stay claimed. The
 * future purchase terms decide whether those rewards are reversed with compensating entries.
 */
export async function revokeEntitlement(
  sql: Sql | TransactionSql,
  revocation: { source: string; at: Date; reason: string },
) {
  if (!revocation.reason.trim() || revocation.reason.length > 100)
    throw new AccountError(400, 'Invalid revocation.')
  const [grant] = await sql`select 1 from entitlement_grants where source=${revocation.source}`
  if (!grant) throw new AccountError(404, 'Unknown entitlement.')
  const saved =
    await sql`insert into entitlement_revocations(source,revoked_at,reason) values(${revocation.source},${revocation.at},${revocation.reason})
    on conflict(source) do nothing returning source`
  return saved.length > 0
}
