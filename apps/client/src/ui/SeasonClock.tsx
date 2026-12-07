import { useEffect, useState } from 'react'

/** Relative time advances from the last server response using the browser's monotonic clock. */
export function SeasonClock({ serverTime, endsAt }: { serverTime: string; endsAt: string }) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const started = performance.now()
    setElapsed(0)
    const tick = () => {
      if (document.visibilityState === 'visible') setElapsed(performance.now() - started)
    }
    const timer = setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [serverTime])
  const minutes = Math.max(
    0,
    Math.ceil((Date.parse(endsAt) - Date.parse(serverTime) - elapsed) / 60_000),
  )
  const days = Math.floor(minutes / 1440),
    hours = Math.floor((minutes % 1440) / 60)
  return (
    <time dateTime={endsAt} title={new Date(endsAt).toUTCString()}>
      {days
        ? days + 'd ' + hours + 'h'
        : hours
          ? hours + 'h ' + (minutes % 60) + 'm'
          : minutes + 'm'}{' '}
      remaining
    </time>
  )
}
