import { useEffect, useRef, useState } from 'react'
import { counterTools, isSpecies, speciesRules, type WheelPrize } from '@mutant-io/game-config'
import type { MissionBoard } from '@mutant-io/shared'

export function prizeLabel(prize: WheelPrize) {
  if (prize.kind === 'coins') return prize.coins + ' coins'
  return (
    (isSpecies(prize.pack)
      ? speciesRules[prize.pack].ability.name
      : counterTools[prize.pack].name) + ' pack'
  )
}
const inks = ['#2b6f8f', '#6b3f8f', '#2f7a5a', '#8f5a2b', '#3f4f8f', '#7a2f4f']

/**
 * The daily wheel. The server draws the segment when the player spins; the wheel only turns to the
 * segment the server reported. Reduced motion shows the result without turning.
 */
export function LoginWheel({
  board,
  busy,
  spin,
}: {
  board: MissionBoard
  busy: boolean
  spin: () => Promise<void>
}) {
  const { wheel } = board.login
  const count = wheel.segments.length
  const step = 360 / count
  const [turn, setTurn] = useState(0)
  const [revealed, setRevealed] = useState(wheel.spunToday)
  const spinning = useRef(false)
  const landed = wheel.prize ? wheel.segments.findIndex((s) => s.id === wheel.prize) : -1
  useEffect(() => {
    if (!spinning.current || landed < 0) return
    spinning.current = false
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    // Five full turns, ending with the landed segment's middle under the pointer at the top.
    setTurn((t) => t - (t % 360) + (reduce ? 0 : 5 * 360) + (360 - (landed + 0.5) * step))
    const timer = setTimeout(() => setRevealed(true), reduce ? 0 : 3200)
    return () => clearTimeout(timer)
  }, [landed, step])
  const result = landed >= 0 ? wheel.segments[landed]! : undefined
  const radius = 120
  const point = (angle: number) => {
    const a = ((angle - 90) * Math.PI) / 180
    return [radius + radius * Math.cos(a), radius + radius * Math.sin(a)] as const
  }
  return (
    <section className="login-wheel" aria-label="Daily wheel">
      <p>
        Spin once a UTC day for coins, an ability pack or a counter-tool pack. Pack prizes are free
        credits that Endless spends before crystals. The server decides the result; nothing here
        requires a purchase.
      </p>
      <div className="wheel-stage">
        <span className="wheel-pointer" aria-hidden="true" />
        <svg
          viewBox={`0 0 ${radius * 2} ${radius * 2}`}
          className="wheel-disc"
          style={{ transform: `rotate(${turn}deg)` }}
          role="img"
          aria-label={'Prizes: ' + wheel.segments.map((s) => prizeLabel(s.prize)).join(', ')}
        >
          {wheel.segments.map((s, i) => {
            const [x1, y1] = point(i * step)
            const [x2, y2] = point((i + 1) * step)
            const [tx, ty] = point((i + 0.5) * step)
            const mid = (i + 0.5) * step
            return (
              <g key={s.id}>
                <path
                  d={`M${radius},${radius} L${x1},${y1} A${radius},${radius} 0 0 1 ${x2},${y2} Z`}
                  fill={inks[i % inks.length]}
                  stroke="#0b1220"
                  strokeWidth="2"
                />
                <text
                  x={radius + (tx - radius) * 0.62}
                  y={radius + (ty - radius) * 0.62}
                  transform={`rotate(${mid} ${radius + (tx - radius) * 0.62} ${radius + (ty - radius) * 0.62})`}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize="9"
                  fill="#f2f6ff"
                >
                  {s.prize.kind === 'coins'
                    ? s.prize.coins + '◎'
                    : prizeLabel(s.prize).replace(' pack', '')}
                </text>
              </g>
            )
          })}
        </svg>
      </div>
      <div className="login-actions" aria-live="polite">
        <button
          className="lobby-primary"
          disabled={busy || wheel.spunToday}
          onClick={() => {
            spinning.current = true
            setRevealed(false)
            void spin()
          }}
        >
          {wheel.spunToday ? 'Spun today' : 'Spin the wheel'}
        </button>
        {revealed && result && <strong>Today: {prizeLabel(result.prize)}</strong>}
      </div>
    </section>
  )
}
