import type { Sql } from 'postgres'
import { AccountError } from './contracts.js'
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
  if (
    !/^[a-z0-9][a-z0-9._-]{1,79}$/.test(grant.product) ||
    !grant.reason.trim() ||
    grant.reason.length > 100
  )
    throw new AccountError(400, 'Invalid entitlement.')
  return sql.begin(async (tx) => {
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
  })
}
