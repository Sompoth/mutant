import {
  analyticsBatchLimit,
  type BrowserAnalyticsEvent,
  type BrowserEvent,
} from '@mutant-io/shared'
import { privacySignal } from './playtest'

/**
 * Screens the player opened, sent in small batches with the session cookie. Gameplay, purchase
 * and sign-in events are recorded by the server and never sent from here.
 */
let queue: BrowserAnalyticsEvent[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let enabled = true
const sent = new Set<string>()

export function setAnalyticsEnabled(value: boolean) {
  enabled = value
  if (!value) {
    queue = []
    clearTimeout(timer)
    timer = undefined
  }
}
function flush() {
  clearTimeout(timer)
  timer = undefined
  if (!queue.length || !enabled || privacySignal()) {
    queue = []
    return
  }
  const batch = queue.splice(0, analyticsBatchLimit)
  void fetch('/arena-net/analytics/events', {
    method: 'POST',
    credentials: 'same-origin',
    keepalive: true,
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
    body: JSON.stringify({ events: batch }),
  })
    .then((r) => {
      // Retry once on a transient failure. Event IDs make a repeated row a no-op.
      if (r.status >= 500) queue.unshift(...batch)
    })
    .catch(() => queue.unshift(...batch.slice(0, analyticsBatchLimit)))
  if (queue.length) timer = setTimeout(flush, 2000)
}
/**
 * `once` limits a view to one report per page load, so reopening a screen in the same visit
 * counts once.
 */
export function trackView(name: BrowserEvent, detail?: string, once = name + (detail ?? '')) {
  if (!enabled || privacySignal() || sent.has(once) || typeof crypto.randomUUID !== 'function')
    return
  sent.add(once)
  queue.push({ id: crypto.randomUUID(), name, ...(detail ? { detail } : {}) })
  timer ??= setTimeout(flush, 2000)
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flush)

async function preference(data?: { enabled?: boolean; internal?: true }) {
  const response = await fetch('/arena-net/analytics/preferences', {
    credentials: 'same-origin',
    cache: 'no-store',
    ...(data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
          body: JSON.stringify(data),
        }
      : {}),
  })
  if (!response.ok) throw Error('Analytics settings are unavailable.')
  const value = (await response.json()) as { enabled: boolean; internal: boolean }
  setAnalyticsEnabled(value.enabled)
  return value
}
export const readAnalyticsPreference = () => preference()
export const saveAnalyticsPreference = (value: boolean) => preference({ enabled: value })

/**
 * Runs once a guest session exists. A browser privacy signal turns analytics off for the account.
 * Browser automation and `?playtest=internal` mark the account as internal test traffic.
 */
export async function applyAnalyticsSignals() {
  const internal =
    navigator.webdriver || new URL(location.href).searchParams.get('playtest') === 'internal'
  try {
    if (privacySignal()) await preference({ enabled: false })
    else if (internal) await preference({ internal: true })
    else await preference()
  } catch {
    /* Without settings, the server keeps its default and nothing extra is sent. */
  }
}
