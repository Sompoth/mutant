import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import type { Cosmetic } from '@mutant-io/game-config'
import { paintItem } from '../rendering/cosmetic-marks'

const glyphSlots = new Set(['emote', 'badge', 'banner', 'victory'])
const cycled = new Set(['spawn', 'elimination'])
/** Seconds since mount, refreshed at 30 Hz while `animated` and motion is allowed. */
function usePreviewTime(animated: boolean) {
  const [time, setTime] = useState(0.5)
  useEffect(() => {
    if (!animated || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0,
      last = 0
    const began = performance.now()
    const step = (now: number) => {
      if (now - last >= 33) {
        last = now
        setTime(0.5 + (now - began) / 1000)
      }
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [animated])
  return time
}
export function CosmeticPreview({
  item,
  animated = false,
}: {
  item: Cosmetic
  animated?: boolean | undefined
}) {
  const time = usePreviewTime(animated && !glyphSlots.has(item.slot))
  const marks: ReactNode[] = []
  // Spawn and elimination marks replay once every 1.6 seconds and rest at mid-animation when still.
  const age = animated && cycled.has(item.slot) ? ((time - 0.5) % 1.6) / 1.2 : 0.5
  paintItem(
    {
      line(points, width, alpha) {
        const pairs: string[] = []
        for (let i = 0; i < points.length; i += 2) pairs.push(points[i] + ',' + points[i + 1])
        marks.push(
          <polyline
            key={marks.length}
            points={pairs.join(' ')}
            fill="none"
            stroke="currentColor"
            strokeWidth={width}
            opacity={alpha}
          />,
        )
      },
      dot(x, y, r, alpha) {
        marks.push(
          <circle key={marks.length} cx={x} cy={y} r={r} fill="currentColor" opacity={alpha} />,
        )
      },
    },
    item,
    time,
    age < 1 ? age : 0.99,
  )
  return (
    <span
      className={'cosmetic-preview sample-' + item.slot + (animated ? ' animated' : '')}
      style={{ '--accent': item.color } as CSSProperties}
      aria-hidden="true"
    >
      {glyphSlots.has(item.slot) ? (
        <b>{item.glyph}</b>
      ) : (
        <>
          <i />
          <svg viewBox="-2 -2 4 4">{marks}</svg>
        </>
      )}
    </span>
  )
}
