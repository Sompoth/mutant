import { useId, useMemo, useState } from 'react'

export interface Series {
  key: string
  label: string
  /** CSS custom property that holds the series color, in fixed slot order. */
  color: string
}
export interface TrendRow {
  x: string
  values: Record<string, number | null>
}

const width = 640,
  height = 200,
  pad = { top: 12, right: 72, bottom: 24, left: 44 }

function niceMax(max: number) {
  if (max <= 0) return 1
  const step = 10 ** Math.floor(Math.log10(max))
  return Math.ceil(max / step) * step
}

/**
 * Lines over UTC days on one axis. Each series carries a legend entry and a label at its last
 * point, so identity never rests on color alone. A crosshair tooltip and a table view are included.
 */
export function TrendChart({
  title,
  rows,
  series,
  format = (v) => v.toLocaleString(),
}: {
  title: string
  rows: TrendRow[]
  series: Series[]
  format?: (v: number) => string
}) {
  const id = useId()
  const [hover, setHover] = useState<number | null>(null)
  const max = useMemo(
    () => niceMax(Math.max(0, ...rows.flatMap((r) => series.map((s) => r.values[s.key] ?? 0)))),
    [rows, series],
  )
  const plotW = width - pad.left - pad.right,
    plotH = height - pad.top - pad.bottom
  const x = (i: number) =>
    pad.left + (rows.length < 2 ? plotW / 2 : (i / (rows.length - 1)) * plotW)
  const y = (v: number) => pad.top + plotH - (v / max) * plotH
  if (!rows.some((r) => series.some((s) => r.values[s.key] !== null)))
    return (
      <figure className="trend">
        <figcaption>{title}</figcaption>
        <p className="empty">No recorded data in this range.</p>
      </figure>
    )
  const paths = series.map((s) => {
    let d = '',
      pen = false
    rows.forEach((r, i) => {
      const v = r.values[s.key]
      if (v === null || v === undefined) {
        pen = false
        return
      }
      d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)
      pen = true
    })
    return d
  })
  const last = (key: string) => {
    for (let i = rows.length - 1; i >= 0; i--) {
      const v = rows[i]!.values[key]
      if (v !== null && v !== undefined) return { i, v }
    }
    return null
  }
  const ticks = [0, max / 2, max]
  const labelEvery = Math.max(1, Math.ceil(rows.length / 6))
  return (
    <figure className="trend">
      <figcaption id={id}>{title}</figcaption>
      {series.length > 1 && (
        <ul className="legend">
          {series.map((s) => (
            <li key={s.key}>
              <i style={{ background: `var(${s.color})` }} aria-hidden="true" />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <div className="plot">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-labelledby={id}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            const px = ((e.clientX - box.left) / box.width) * width
            const i = Math.round(((px - pad.left) / plotW) * (rows.length - 1))
            setHover(Math.min(rows.length - 1, Math.max(0, i)))
          }}
          onPointerLeave={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={pad.left} x2={pad.left + plotW} y1={y(t)} y2={y(t)} />
              <text className="tick" x={pad.left - 6} y={y(t) + 4} textAnchor="end">
                {format(t)}
              </text>
            </g>
          ))}
          {rows.map((r, i) =>
            i % labelEvery === 0 || i === rows.length - 1 ? (
              <text key={r.x} className="tick" x={x(i)} y={height - 6} textAnchor="middle">
                {r.x.slice(5)}
              </text>
            ) : null,
          )}
          {hover !== null && (
            <line
              className="crosshair"
              x1={x(hover)}
              x2={x(hover)}
              y1={pad.top}
              y2={pad.top + plotH}
            />
          )}
          {series.map((s, n) => (
            <path key={s.key} d={paths[n]} className="line" style={{ stroke: `var(${s.color})` }} />
          ))}
          {series.map((s) => {
            const end = last(s.key)
            if (!end) return null
            return (
              <g key={s.key}>
                <circle
                  cx={x(end.i)}
                  cy={y(end.v)}
                  r={4}
                  className="dot"
                  style={{ fill: `var(${s.color})` }}
                />
                {series.length <= 4 && (
                  <text className="end-label" x={x(end.i) + 8} y={y(end.v) + 4}>
                    {format(end.v)}
                  </text>
                )}
              </g>
            )
          })}
          {hover !== null &&
            series.map((s) => {
              const v = rows[hover]!.values[s.key]
              return v === null || v === undefined ? null : (
                <circle
                  key={s.key}
                  cx={x(hover)}
                  cy={y(v)}
                  r={4}
                  className="dot"
                  style={{ fill: `var(${s.color})` }}
                />
              )
            })}
        </svg>
        {hover !== null && (
          <div className="tooltip" style={{ left: `${(x(hover) / width) * 100}%` }} role="status">
            <strong>{rows[hover]!.x}</strong>
            {series.map((s) => (
              <span key={s.key}>
                <i style={{ background: `var(${s.color})` }} aria-hidden="true" />
                {s.label}{' '}
                {rows[hover]!.values[s.key] == null ? '—' : format(rows[hover]!.values[s.key]!)}
              </span>
            ))}
          </div>
        )}
      </div>
      <details>
        <summary>Table view</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {series.map((s) => (
                <th scope="col" key={s.key}>
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.x}>
                <th scope="row">{r.x}</th>
                {series.map((s) => (
                  <td key={s.key}>{r.values[s.key] == null ? '—' : format(r.values[s.key]!)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}
