import { useCallback, useEffect, useState } from 'react'
import type { AdminLive, AdminWindow } from '@mutant-io/shared'
import { get, post, when } from './api'

const duration = (s: number) => {
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60)
  return (d ? d + 'd ' : '') + h + 'h ' + m + 'm'
}

function Windows({ title, rows }: { title: string; rows: AdminWindow[] }) {
  return (
    <>
      <h3>{title}</h3>
      {rows.length ? (
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Name</th>
              <th>Starts</th>
              <th>Ends</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <code>{r.id}</code>
                </td>
                <td>{r.name}</td>
                <td>{when(r.startsAt)}</td>
                <td>{r.endsAt ? when(r.endsAt) : 'Permanent'}</td>
                <td>
                  <span
                    className={
                      'badge' +
                      (r.status === 'active' ? ' good' : r.status === 'ended' ? ' muted' : '')
                    }
                  >
                    {r.status}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">None.</p>
      )}
    </>
  )
}

const kinds = {
  season: { label: 'Season', path: 'seasons', key: 'definition' },
  events: { label: 'Seasonal events', path: 'events', key: 'definitions' },
  collection: { label: 'Shop collection', path: 'collections', key: 'definition' },
} as const
type Kind = keyof typeof kinds

/** Paste or draft a definition, then schedule it. The server validates it as the operator command does. */
function Scheduler({ done }: { done: () => void }) {
  const [kind, setKind] = useState<Kind>('season')
  const [text, setText] = useState('')
  const [start, setStart] = useState('')
  const [id, setId] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const draft = async () => {
    setMessage('')
    try {
      const startUtc = start + 'T00:00:00Z'
      const template = await get<unknown>(
        'template?kind=' +
          kind +
          '&start=' +
          encodeURIComponent(startUtc) +
          (kind === 'season' ? '&id=' + encodeURIComponent(id) : ''),
      )
      setText(JSON.stringify(template, null, 2))
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Template unavailable.')
    }
  }
  return (
    <section className="panel" aria-label="Schedule">
      <h3>Schedule</h3>
      <p className="note">
        Scheduled seasons, events and collections cannot be edited or removed afterwards. Check the
        dates (UTC) before scheduling.
      </p>
      <div className="filters">
        <label>
          What
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as Kind)
              setText('')
            }}
          >
            {Object.entries(kinds).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        {kind !== 'collection' && (
          <>
            <label>
              Start day (UTC)
              <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            {kind === 'season' && (
              <label>
                Season ID
                <input value={id} placeholder="season-2" onChange={(e) => setId(e.target.value)} />
              </label>
            )}
            <button type="button" disabled={!start} onClick={() => void draft()}>
              Load draft
            </button>
          </>
        )}
      </div>
      <label className="block">
        Definition (JSON)
        <textarea
          rows={14}
          value={text}
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <button
        disabled={busy || !text.trim()}
        onClick={async () => {
          let parsed: unknown
          try {
            parsed = JSON.parse(text)
          } catch {
            setMessage('The definition is not valid JSON.')
            return
          }
          if (
            !window.confirm(
              'Schedule this ' + kinds[kind].label.toLowerCase() + '? It cannot be undone.',
            )
          )
            return
          setBusy(true)
          setMessage('')
          try {
            await post(kinds[kind].path, { [kinds[kind].key]: parsed })
            setMessage('Scheduled. Recorded in the audit log.')
            setText('')
            done()
          } catch (e) {
            setMessage(e instanceof Error ? e.message : 'Scheduling failed.')
          } finally {
            setBusy(false)
          }
        }}
      >
        {busy ? 'Scheduling…' : 'Schedule'}
      </button>
      {message && <p role="status">{message}</p>}
    </section>
  )
}

function RankedVoid() {
  const [match, setMatch] = useState('')
  const [reason, setReason] = useState('')
  const [message, setMessage] = useState('')
  return (
    <form
      className="panel"
      aria-label="Void a ranked match"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!window.confirm('Void this ranked match and reverse its rating changes?')) return
        try {
          const r = await post<{ invalidated: boolean }>('ranked/void', { match, reason })
          setMessage(r.invalidated ? 'Match voided.' : 'This match was already voided.')
        } catch (error) {
          setMessage(error instanceof Error ? error.message : 'Failed.')
        }
      }}
    >
      <h3>Void a ranked match</h3>
      <div className="filters">
        <label>
          Match ID
          <input required value={match} onChange={(e) => setMatch(e.target.value)} />
        </label>
        <label>
          Reason
          <input
            required
            maxLength={100}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <button>Void match</button>
      </div>
      {message && <p role="status">{message}</p>}
    </form>
  )
}

export function LiveOps() {
  const [live, setLive] = useState<AdminLive | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(() => {
    get<AdminLive>('live').then(setLive, (e: Error) => setError(e.message))
  }, [])
  useEffect(() => {
    load()
    const timer = setInterval(load, 15_000)
    return () => clearInterval(timer)
  }, [load])
  return (
    <section aria-label="Live operations">
      {error && <p role="alert">{error}</p>}
      {live && (
        <>
          <div className="tiles">
            <div className="tile">
              <span>Players online</span>
              <strong>{live.occupancy.connectedHumans}</strong>
            </div>
            <div className="tile">
              <span>Rooms</span>
              <strong>{live.occupancy.rooms}</strong>
            </div>
            <div className="tile">
              <span>AI players</span>
              <strong>{live.occupancy.livingBots}</strong>
            </div>
            <div className="tile">
              <span>Server uptime</span>
              <strong>{duration(live.server.uptimeSeconds)}</strong>
              <small>{Math.round(live.server.rssBytes / 1048576)} MB memory</small>
            </div>
          </div>
          <Windows title="Seasons" rows={live.seasons} />
          <Windows title="Seasonal events" rows={live.events} />
          <Windows title="Shop collections" rows={live.collections} />
        </>
      )}
      <Scheduler done={load} />
      <RankedVoid />
    </section>
  )
}
