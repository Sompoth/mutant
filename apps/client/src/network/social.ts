import { GuestError, logoutGuest, session } from './account'
import type { FieldEntry, SocialList } from '@mutant-io/shared'
export type FieldState = SocialList & { entry: Extract<FieldEntry, { kind: 'invite' }> | null }
export async function openSocial() {
  try {
    await session()
  } catch (e) {
    if (!(e instanceof GuestError) || e.status !== 401) throw e
    await logoutGuest()
    await session()
  }
}
export async function field<T>(
  path: string,
  data?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  return serviceRequest<T>('social', path, data, signal)
}
export async function serviceRequest<T>(
  area: 'social' | 'ranked',
  path: string,
  data?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(10000)
  const r = await fetch('/arena-net/' + area + '/' + path, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    ...(data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
          body: JSON.stringify(data),
        }
      : {}),
  })
  const result = await r.json().catch(() => null)
  if (!r.ok || result === null)
    throw new GuestError(r.status, result?.error ?? 'Field network is unavailable.')
  return result as T
}
export function consumeAccountLink() {
  const fragment = location.hash.slice(1)
  const token = /^(verify|reset)=([a-f0-9]{64})$/.exec(fragment)
  if (token || fragment === 'account' || fragment === 'account-error') {
    history.replaceState(null, '', location.pathname + location.search)
    return { kind: token?.[1] ?? fragment, token: token?.[2] ?? '' }
  }
  return null
}
