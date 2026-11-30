import { HEALTH_PATH, isHealthResponse } from '@mutant-io/shared'
import { useEffect, useState } from 'react'

export interface ServerHealth {
  status: 'checking' | 'online' | 'offline'
  latency: number | null
}

export function useServerHealth() {
  const [health, setHealth] = useState<ServerHealth>({ status: 'checking', latency: null })
  useEffect(() => {
    let stopped = false
    let retry: ReturnType<typeof setTimeout>
    const abort = new AbortController()
    async function check() {
      const start = performance.now()
      const timeout = AbortSignal.timeout(4000)
      try {
        const response = await fetch(HEALTH_PATH, {
          cache: 'no-store',
          signal: AbortSignal.any([abort.signal, timeout]),
        })
        if (!response.ok || !isHealthResponse(await response.json()))
          throw new Error('Health check failed')
        if (!stopped)
          setHealth({ status: 'online', latency: Math.round(performance.now() - start) })
      } catch {
        if (!stopped) setHealth({ status: 'offline', latency: null })
      }
      if (!stopped)
        retry = setTimeout(() => {
          void check()
        }, 5000)
    }
    void check()
    return () => {
      stopped = true
      clearTimeout(retry)
      abort.abort()
    }
  }, [])
  return health
}
