import type { DirectoryView, Launch, RankedEntry } from '@mutant-io/shared'
import { trackPlaytest } from './playtest'
export type ArenaEntry =
  | RankedEntry
  | Extract<Launch, { kind: 'competitive' }>
  | { kind: 'quick' }
  | { kind: 'public'; id: string }
  | { kind: 'create'; ticket: string }
  | { kind: 'invite'; id: string; ticket: string; accountRequired?: true }
async function request<T>(path: string, signal: AbortSignal, body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch('/arena-net/lobby/' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      cache: 'no-store',
      ...(body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    })
  } catch {
    throw new Error('The server is unavailable. Check your connection and retry.')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || !data)
    throw new Error(
      typeof data?.error === 'string' ? data.error : 'The server is unavailable. Please retry.',
    )
  return data as T
}
export function loadDirectory(signal: AbortSignal) {
  return request<DirectoryView>('rooms', signal)
}
export async function prepareEntry(launch: Launch, signal: AbortSignal): Promise<ArenaEntry> {
  if (launch.kind === 'quick') trackPlaytest('quick_play')
  if (launch.kind === 'create') {
    const { ticket } = await request<{ ticket: string }>('rooms', signal, launch.settings)
    return { kind: 'create', ticket }
  }
  if (launch.kind === 'invite') {
    const { ticket, roomId } = await request<{ ticket: string; roomId: string }>(
      'invite/' + encodeURIComponent(launch.code),
      signal,
      { password: launch.password },
    )
    return { kind: 'invite', id: roomId, ticket }
  }
  return launch
}
export function invitationUrl(code: string) {
  const url = new URL(location.pathname, location.origin)
  url.searchParams.set('room', code)
  return url.href
}
