import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import type { Cosmetic, CosmeticSlot } from '@mutant-io/game-config'
import { anatomy } from '../rendering/atlas-layout'
import { paintItem } from '../rendering/cosmetic-marks'

/** Species shown in the preview, drawn from the same atlases as the arena. */
export const previewSpecies = {
  protoform: { label: 'Protoform', sheet: '/biome/specimens.webp' },
  vesicle: { label: 'Vesicle', sheet: '/biome/specimens.webp' },
  predator: { label: 'Predator', sheet: '/biome/evolutions.webp' },
  titan: { label: 'Titan', sheet: '/biome/evolutions.webp' },
  phantom: { label: 'Phantom', sheet: '/biome/evolutions.webp' },
} as const
export type PreviewSpecies = keyof typeof previewSpecies
const layerOrder: CosmeticSlot[] = ['skin', 'nucleus', 'membrane', 'trail', 'spawn', 'elimination']
const glyphSlots: CosmeticSlot[] = ['badge', 'banner', 'emote', 'victory']

function reducedMotion() {
  return (
    document.documentElement.dataset.motion === 'reduced' ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}
function marks(item: Cosmetic, time: number, age: number, key: string) {
  const out: ReactNode[] = []
  paintItem(
    {
      line(points, width, alpha) {
        const pairs: string[] = []
        for (let i = 0; i < points.length; i += 2) pairs.push(points[i] + ',' + points[i + 1])
        out.push(
          <polyline
            key={key + out.length}
            points={pairs.join(' ')}
            fill="none"
            stroke={item.color}
            strokeWidth={width}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={alpha}
          />,
        )
      },
      dot(x, y, r, alpha) {
        out.push(
          <circle key={key + out.length} cx={x} cy={y} r={r} fill={item.color} opacity={alpha} />,
        )
      },
    },
    item,
    time,
    age,
  )
  return out
}

/**
 * A large organism wearing `items`. Drag it or use the arrow keys to steer, which points the trail.
 * Spawn and elimination effects replay every two seconds. Collision size never changes: every
 * design is drawn in units of the same body radius.
 */
export function OrganismPreview({
  items,
  species,
  onSpecies,
}: {
  items: Cosmetic[]
  species: PreviewSpecies
  onSpecies: (s: PreviewSpecies) => void
}) {
  const [time, setTime] = useState(0.5)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const heading = useRef({ x: 1, y: 0 }),
    drag = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (reducedMotion()) return
    let frame = 0,
      last = 0
    const began = performance.now()
    const step = (now: number) => {
      if (now - last >= 33) {
        last = now
        setTime(0.5 + (now - began) / 1000)
        if (!drag.current)
          setOffset((o) =>
            Math.abs(o.x) + Math.abs(o.y) < 0.002 ? o : { x: o.x * 0.9, y: o.y * 0.9 },
          )
      }
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [])
  function steer(dx: number, dy: number) {
    const length = Math.hypot(dx, dy)
    if (length > 0.001) heading.current = { x: dx / length, y: dy / length }
    setOffset((o) => ({
      x: Math.max(-0.45, Math.min(0.45, o.x + dx)),
      y: Math.max(-0.45, Math.min(0.45, o.y + dy)),
    }))
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    const scale = 4 / e.currentTarget.clientWidth
    steer((e.clientX - drag.current.x) * scale, (e.clientY - drag.current.y) * scale)
    drag.current = { x: e.clientX, y: e.clientY }
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    const step = 0.12,
      moves: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      }
    const m = moves[e.key]
    if (!m) return
    e.preventDefault()
    steer(m[0], m[1])
  }
  const age = ((time - 0.5) % 2) / 1.4
  const angle = (Math.atan2(heading.current.y, heading.current.x) * 180) / Math.PI
  const look = anatomy[species]
  // The sprite's body radius maps to one preview unit: a quarter of the stage width.
  const scale = 25 / look.radius
  const sprite: CSSProperties = {
    backgroundImage: 'url(' + previewSpecies[species].sheet + ')',
    backgroundSize: '300% 100%',
    width: 512 * scale + '%',
    height: 512 * scale + '%',
    left: 50 - look.centerX * scale + '%',
    top: 50 - look.centerY * scale + '%',
    backgroundPosition: (look.slot / 2) * 100 + '% 0',
  }
  const shown = layerOrder.flatMap((slot) => items.filter((i) => i.slot === slot))
  const glyphs = glyphSlots.flatMap((slot) => items.filter((i) => i.slot === slot))
  return (
    <figure className="organism-preview">
      <div
        className="organism-stage"
        role="img"
        tabIndex={0}
        aria-label={
          previewSpecies[species].label +
          ' preview' +
          (items.length ? ' wearing ' + items.map((i) => i.name).join(', ') : '') +
          '. Drag or use the arrow keys to steer.'
        }
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={key}
      >
        <div
          className="organism-body"
          style={{ transform: `translate(${offset.x * 25}%, ${offset.y * 25}%)` }}
        >
          <span className="organism-sprite" style={sprite} aria-hidden="true" />
          <svg viewBox="-2 -2 4 4" aria-hidden="true">
            {shown.map((item) =>
              item.slot === 'trail' ? (
                <g key={item.id} transform={`rotate(${angle + 180})`}>
                  {marks(item, time, age, item.id)}
                </g>
              ) : item.slot === 'elimination' ? (
                <g key={item.id} transform="translate(1.25 -1.1) scale(0.45)">
                  {marks(item, time, age, item.id)}
                </g>
              ) : (
                <g key={item.id}>{marks(item, time, age, item.id)}</g>
              ),
            )}
          </svg>
        </div>
        {glyphs.length > 0 && (
          <div className="organism-glyphs" aria-hidden="true">
            {glyphs.map((g) => (
              <span key={g.id} style={{ color: g.color }} title={g.name}>
                {g.glyph}
              </span>
            ))}
          </div>
        )}
      </div>
      <figcaption>
        <span>Preview species</span>
        <span className="organism-species">
          {(Object.keys(previewSpecies) as PreviewSpecies[]).map((s) => (
            <button key={s} aria-pressed={s === species} onClick={() => onSpecies(s)}>
              {previewSpecies[s].label}
            </button>
          ))}
        </span>
      </figcaption>
    </figure>
  )
}
