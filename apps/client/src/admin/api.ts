const base = '/arena-net/admin/'

async function read<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw Error((body as { error?: string }).error ?? 'Request failed.')
  return body as T
}

/** Reads from the admin API. The server decides access on every request. */
export const get = <T>(path: string, signal?: AbortSignal) =>
  fetch(base + path, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: signal ?? null,
  }).then(read<T>)

/** Changes something. Every change is recorded in the audit log with the signed-in admin. */
export const post = <T>(path: string, body: Record<string, unknown>) =>
  fetch(base + path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-mutant-request': '1' },
    body: JSON.stringify(body),
  }).then(read<T>)

export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—')
export const money = (minor: number, currency: string) =>
  (minor / 100).toLocaleString(undefined, { style: 'currency', currency: currency.toUpperCase() })
