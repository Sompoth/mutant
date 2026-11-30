import { useState } from 'react'
import type { ServerHealth } from '../network/useServerHealth'
import type { RenderStats } from '../rendering/field'
import { Icon } from './Icons'

export function Diagnostics({ stats, health }: { stats: RenderStats; health: ServerHealth }) {
  const [expanded, setExpanded] = useState(
    () => window.matchMedia('(min-width: 701px) and (min-height: 540px)').matches,
  )
  return (
    <aside className="diagnostics hud-panel">
      <button
        className="diagnostics-heading"
        aria-label="Diagnostics"
        aria-expanded={expanded}
        aria-controls="diagnostics-data"
        onClick={() => setExpanded(!expanded)}
      >
        <Icon name="pulse" size={17} />
        <span>Diagnostics</span>
        <span className="dev-badge">DEV</span>
        <Icon
          name="chevron"
          size={13}
          style={{ transform: expanded ? 'none' : 'rotate(180deg)' }}
        />
      </button>
      {expanded && (
        <dl id="diagnostics-data" className="diagnostics-data">
          <div>
            <dt>Renderer</dt>
            <dd>{stats.renderer}</dd>
          </div>
          <div>
            <dt>Frame rate</dt>
            <dd className="fps-value">
              {stats.fps || '—'} <small>FPS</small>
            </dd>
          </div>
          <div>
            <dt>HTTP health RTT</dt>
            <dd>
              {health.latency ?? '—'} <small>ms</small>
            </dd>
          </div>
          <div>
            <dt>Viewport</dt>
            <dd>
              {stats.width || '—'}
              <span className="times"> × </span>
              {stats.height || '—'}
            </dd>
          </div>
        </dl>
      )}
    </aside>
  )
}
