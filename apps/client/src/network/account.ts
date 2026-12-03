import type { GuestProfile } from '@mutant-io/shared'
import { trackPlaytest } from './playtest'

export class GuestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
async function request<T>(action: string, data?: Record<string, string>): Promise<T> {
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
export const logoutGuest = () => request('logout', {})
