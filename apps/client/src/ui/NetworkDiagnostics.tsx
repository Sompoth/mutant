import { useEffect, useState } from 'react'
import type { ConnectionStatus } from '../game/session'
import { undoReasons, type EatStats } from '../network/interactions'

const number = (v: number | null | undefined, unit: string, digits = 0) =>
  v == null ? '—' : v.toFixed(digits) + ' ' + unit
function undoSummary(eats: EatStats) {
  const parts = undoReasons.filter((r) => eats.reasons[r]).map((r) => r + ' ' + eats.reasons[r])
  if (eats.recaught) parts.push('re-caught ' + eats.recaught)
  return parts.length ? parts.join(' · ') : 'none'
}
export function NetworkDiagnostics({
  connection,
  fps,
}: {
  connection: ConnectionStatus
  fps: number
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    function key(e: KeyboardEvent) {
      // Plain F3 sends an emoji reaction.
      if (e.code === 'F3' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        if (!e.repeat) setOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const m = connection.state === 'live' ? connection.measurements : undefined
  const ping = connection.state === 'live' ? connection.ping : null
  return (
    <>
      <button
        className="network-toggle"
        type="button"
        aria-label="Network diagnostics"
        aria-keyshortcuts="Shift+F3"
        aria-expanded={open}
        title="Network diagnostics (Shift+F3)"
        onClick={() => setOpen(!open)}
      >
        Ping {number(ping, 'ms')}
      </button>
      {open && (
        <aside className="network-diagnostics hud-panel" aria-label="Network diagnostics">
          <header>
            <strong>Network diagnostics</strong>
            <button aria-label="Close network diagnostics" onClick={() => setOpen(false)}>
              ×
            </button>
          </header>
          <dl>
            {[
              ['Client frames', number(fps || null, 'FPS')],
              ['Frame time', number(m?.frameMs, 'ms', 1)],
              ['Visible entities', m?.visibleEntities ?? '—'],
              ['WebSocket RTT', number(ping, 'ms')],
              ['Arrival jitter', number(m?.jitterMs, 'ms', 1)],
              ['Server ticks', number(m?.tickHz, 'Hz', 1)],
              ['Tick work', number(m?.tickMs, 'ms', 2)],
              ['Snapshots', number(m?.snapshotHz, 'Hz', 1)],
              ['Last interval', number(m?.intervalMs, 'ms', 1)],
              [
                'Inbound / outbound',
                [m?.downBps, m?.upBps]
                  .map((v) => number(v == null ? null : v / 1000, 'kB/s', 1))
                  .join(' / '),
              ],
              ['Snapshot payload', number(m?.frameBytes, 'B')],
              ['Pending inputs', m?.pending ?? '—'],
              ['Correction', number(m?.correction, 'units', 1)],
              ['Predicted actions pending', m?.pendingInteractions ?? '—'],
              ['Prediction confirmation', number(m?.confirmMs, 'ms')],
              [
                'Predictions confirmed / rejected',
                m ? m.confirmedPredictions + ' / ' + m.rejectedPredictions : '—',
              ],
              [
                'Eats shown / confirmed / undone',
                m ? `${m.eats.predicted} / ${m.eats.confirmed} / ${m.eats.undone}` : '—',
              ],
              ['Undo reasons', m ? undoSummary(m.eats) : '—'],
              ['Interpolation target', number(m?.bufferMs, 'ms')],
              ['Buffer underruns', m?.underruns ?? '—'],
              ['Unsent inputs', m?.unsent ?? '—'],
              [
                'Transport',
                m
                  ? m.congested
                    ? 'Congested'
                    : m.deliveryStalled
                      ? 'Delivery gap'
                      : 'Ready'
                  : '—',
              ],
              ['Socket queue', number(m?.queuedBytes, 'B')],
              ['Server queue', number(m?.serverQueued, 'B')],
              ['Skipped snapshots', m?.skipped ?? '—'],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </aside>
      )}
    </>
  )
}
