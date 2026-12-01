import type { CSSProperties, ReactNode } from 'react'
import type { Cosmetic } from '@mutant-io/game-config'
import { paintItem } from '../rendering/cosmetic-marks'

export function CosmeticPreview({ item }: { item: Cosmetic }) {
  const marks: ReactNode[] = []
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
    0.5,
  )
  return (
    <span
      className={'cosmetic-preview sample-' + item.slot}
      style={{ '--accent': item.color } as CSSProperties}
      aria-hidden="true"
    >
      {item.slot === 'emote' || item.slot === 'badge' ? (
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
