import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Appearance } from '@mutant-io/game-config'
import { attachCameraInput, type FieldCamera } from '../input/camera'
import type { RenderStats } from '../rendering/field'
import type { PresentationSettings } from '../game/preferences'

export function useObservation(
  camera: FieldCamera,
  settings: PresentationSettings,
  anchor: RefObject<HTMLDivElement | null>,
  appearance: Appearance | undefined,
  paused: boolean,
) {
  const host = useRef<HTMLDivElement>(null)
  const state = useRef({ appearance, paused })
  const sync = useRef<(() => void) | undefined>(undefined)
  const [stats, setStats] = useState<RenderStats>({
    renderer: 'Starting',
    fps: 0,
    width: 0,
    height: 0,
  })
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    state.current = { appearance, paused }
    sync.current?.()
  }, [appearance, paused])
  useEffect(() => {
    const surface = host.current,
      frame = anchor.current
    if (!surface || !frame) return
    const controller = new AbortController()
    const detach = attachCameraInput(surface, camera)
    void import('../rendering/field')
      .then(async ({ createObservationField }) => {
        if (controller.signal.aborted) return
        const update = await createObservationField(
          surface,
          camera,
          setStats,
          controller.signal,
          settings,
          frame,
          () => state.current,
        )
        if (!controller.signal.aborted) {
          sync.current = update
          update?.()
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      sync.current = undefined
      detach()
      controller.abort()
    }
  }, [camera, settings, anchor])
  return { host, stats, failed }
}
