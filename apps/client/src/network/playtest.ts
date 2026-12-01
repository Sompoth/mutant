import { playtestMask, type PlaytestEvent, type PlaytestVisit } from '@mutant-io/shared'

const playedKey = 'mutant.playtest.played'
let visit: PlaytestVisit | undefined
let visibleFrom: number | undefined
let elapsed = 0
let pending: ReturnType<typeof setTimeout> | undefined
export function privacySignal() {
  return (
    navigator.doNotTrack === '1' ||
    (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true
  )
}
function report() {
  clearTimeout(pending)
  pending = undefined
  if (!visit || privacySignal()) return
  const now = performance.now()
  if (visibleFrom !== undefined) elapsed += Math.max(0, now - visibleFrom)
  visibleFrom = document.hidden ? undefined : now
  visit.seconds = Math.min(86400, Math.floor(elapsed / 1000))
  void fetch('/arena-net/playtest', {
    method: 'POST',
    credentials: 'omit',
    keepalive: true,
    referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
    body: JSON.stringify(visit),
  }).catch(() => {
    /* A later cumulative report can deliver the same events. */
  })
}
export function trackPlaytest(event: PlaytestEvent) {
  if (!visit || privacySignal()) return
  const flag = playtestMask(event)
  if (visit.seen & flag) return
  visit.seen |= flag
  if (event === 'join') {
    try {
      localStorage.setItem(playedKey, '1')
    } catch {
      /* In-memory only. */
    }
  }
  pending ??= setTimeout(report, 150)
}
export function observePlaytest(consent: boolean) {
  if (!consent || privacySignal() || typeof crypto.randomUUID !== 'function') {
    clearTimeout(pending)
    pending = undefined
    visibleFrom = undefined
    visit = undefined
    elapsed = 0
    try {
      localStorage.removeItem(playedKey)
    } catch {
      /* Storage may be disabled. */
    }
    return
  }
  if (!visit) {
    let returning = false
    try {
      returning = localStorage.getItem(playedKey) === '1'
    } catch {
      /* In-memory only. */
    }
    visit = {
      id: crypto.randomUUID(),
      cohort:
        navigator.webdriver || new URL(location.href).searchParams.get('playtest') === 'internal'
          ? 'internal'
          : 'public',
      seen: playtestMask('landing') | (returning ? playtestMask('returning') : 0),
      seconds: 0,
    }
  }
  visibleFrom = document.hidden ? undefined : performance.now()
  report()
  const heartbeat = setInterval(() => {
    if (!document.hidden) report()
  }, 60000)
  document.addEventListener('visibilitychange', report)
  window.addEventListener('pagehide', report)
  return () => {
    clearInterval(heartbeat)
    clearTimeout(pending)
    pending = undefined
    document.removeEventListener('visibilitychange', report)
    window.removeEventListener('pagehide', report)
  }
}
