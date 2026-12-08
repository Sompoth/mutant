import type { GuestProfile } from '@mutant-io/shared'
import { trackPlaytest } from './playtest'
import { applyAnalyticsSignals } from './analytics'

export class GuestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
async function request<T>(
  action: string,
  data?: Record<string, string | number | null>,
): Promise<T> {
  const response = await fetch('/arena-net/account/' + action, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(7000),
    ...(data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
          body: JSON.stringify(data),
        }
      : {}),
  }).catch(() => {
    throw new GuestError(503, 'Progress storage is unavailable. Retry when connected.')
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result)
    throw new GuestError(
      response.ok ? 503 : response.status,
      result?.error || 'Progress storage is unavailable.',
    )
  return result as T
}
let opening: Promise<unknown> | undefined
let signalled = false
export async function session() {
  if (!opening) {
    const renew = () => request('session', {})
    opening = (
      navigator.locks ? navigator.locks.request('mutant-guest-session', renew) : renew()
    ).finally(() => {
      opening = undefined
    })
  }
  await opening
  if (!signalled) {
    signalled = true
    void applyAnalyticsSignals()
  }
}
export async function readProfile() {
  await session()
  return request<GuestProfile>('profile')
}
export async function arenaCredential(accountRequired = false) {
  const issue = async () => (await request<{ ticket: string }>('ticket', {})).ticket
  if (!accountRequired) {
    try {
      await session()
      return await issue()
    } catch {
      return undefined
    }
  }
  // Social entries arrive from an authenticated response. Reuse its cookie.
  // Three seven-second attempts fit inside a newly delivered private reservation.
  for (let attempt = 1; ; attempt++) {
    try {
      return await issue()
    } catch (error) {
      if (attempt >= 3 || !(error instanceof GuestError) || error.status < 500) throw error
    }
  }
}
export async function accountAction(action: string, data: Record<string, string> = {}) {
  const result = await request<GuestProfile>(action, data)
  if (action === 'buy') trackPlaytest('coin_purchase')
  return result
}
export const readSeasonArchive = (before?: string) =>
  request<import('@mutant-io/shared').SeasonArchive>(
    'seasons' + (before ? '?before=' + encodeURIComponent(before) : ''),
  )
export const logoutGuest = () => request('logout', {})
/** Arms an owned life boost for the next Endless lives, or disarms the slot with null. */
export const armBoost = (slot: 'start' | 'growth', product: string | null) =>
  request<import('@mutant-io/shared').LifeBoostView>('arm-boost', { slot, product })
type PassResult = import('@mutant-io/shared').PassClaimResult
export async function readBattlePass(season?: string) {
  await session()
  return request<import('@mutant-io/shared').BattlePassView>(
    'battle-pass' + (season ? '?season=' + encodeURIComponent(season) : ''),
  )
}
export const claimPassReward = (season: string, tier: number, track: 'free' | 'premium') =>
  request<PassResult>('pass-claim', { season, tier: String(tier), track })
export const claimAllPassRewards = (season: string) =>
  request<PassResult>('pass-claim-all', { season })
/** Available only when the server runs with BATTLE_PASS_DEV_GRANTS outside production. */
export const grantDevelopmentPremium = (season: string) =>
  request<import('@mutant-io/shared').BattlePassView>('dev/premium-pass', { season })
type MissionBoard = import('@mutant-io/shared').MissionBoard
type MissionResult = { board: MissionBoard; claimed: number }
export async function readMissions() {
  await session()
  return request<MissionBoard>('missions')
}
/** Claims carry only the mission key. The server decides progress and the date. */
export const claimMissionReward = (key: string) => request<MissionResult>('mission-claim', { key })
export const claimAllMissionRewards = () => request<MissionResult>('mission-claim-all', {})
export const claimLoginReward = () => request<MissionResult>('login-claim', {})
type SeasonalEventBoard = import('@mutant-io/shared').SeasonalEventBoard
export async function readSeasonalEvents() {
  await session()
  return request<SeasonalEventBoard>('events')
}
/** Claims name only the event and reward. Progress comes from the server's receipts. */
export const claimSeasonalEventReward = (event: string, reward: string | null) =>
  request<{ board: SeasonalEventBoard; claimed: number }>(
    'event-claim',
    reward === null ? { event } : { event, reward },
  )
type ShopView = import('@mutant-io/shared').ShopView
export async function readShop() {
  await session()
  return request<ShopView>('shop')
}
/** Sends the price the player confirmed. The server refuses the purchase if it has changed. */
export async function buyCosmetic(item: string, price: number, currency: 'coins' | 'crystals') {
  const result = await request<GuestProfile>('buy', { item, price, currency })
  trackPlaytest('coin_purchase')
  return result
}
export const equipCosmetic = (item: string, unequip: boolean) =>
  request<GuestProfile>(unequip ? 'unequip' : 'equip', { item })
/** Available only when the server runs with BATTLE_PASS_DEV_GRANTS outside production. */
export const simulateDevelopmentPurchase = (product: string) =>
  request<ShopView>('dev/simulate-purchase', { product })
