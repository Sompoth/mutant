import { useEffect, useRef, useState } from 'react'
import { attachCameraInput, type FieldCamera } from '../input/camera'
import type { RenderStats } from '../rendering/field'

export function useObservation(camera: FieldCamera) {
  const host = useRef<HTMLDivElement>(null)
  const [stats, setStats] = useState<RenderStats>({
    renderer: 'Starting',
    fps: 0,
    width: 0,
    height: 0,
  })
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const surface = host.current
    if (!surface) return
    const controller = new AbortController()
    const detach = attachCameraInput(surface, camera)
    void import('../rendering/field')
      .then(async ({ createObservationField }) => {
        if (!controller.signal.aborted)
          await createObservationField(surface, camera, setStats, controller.signal)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      detach()
      controller.abort()
    }
  }, [camera])
  return { host, stats, failed }
}
