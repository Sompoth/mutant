import { useEffect, useRef, useState } from 'react'
import { ObserverScene } from './ObserverScene'
import type { ObserverView } from '@mutant-io/shared'
import { field } from '../../network/social'
export function Spectate() {
  const [watching, watch] = useState(''),
    [frame, show] = useState<ObserverView | null>(null),
    [error, fail] = useState(''),
    [follow, setFollow] = useState(0)
  const target = useRef(0)
  function select(id: number) {
    target.current = id
    setFollow(id)
  }
  const camera = useRef<{ x: number; y: number } | null>(null),
    drag = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (!watching) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const p = camera.current,
          followed = target.current,
          v = await field<ObserverView>(
            'spectate?view=' +
              watching +
              '&follow=' +
              followed +
              (p ? '&x=' + p.x + '&y=' + p.y : ''),
            undefined,
            controller.signal,
          )
        if (!controller.signal.aborted) {
          show(v)
          if (camera.current === p && followed === target.current)
            camera.current = { x: v.x, y: v.y }
          if (
            followed &&
            target.current === followed &&
            !v.roster.some((row) => row.id === followed)
          )
            select(0)
          timer = setTimeout(() => void poll(), 500)
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          fail((e as Error).message)
          watch('')
        }
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [watching])
  useEffect(
    () => () => {
      if (watching) void field('unwatch', { viewId: watching }).catch(() => {})
    },
    [watching],
  )
  return (
    <section className="social-section">
      <h3>{frame && watching ? frame.name : 'Spectate a private arena'}</h3>
      {watching ? (
        <>
          {frame ? (
            <>
              <label>
                Follow player
                <select value={follow} onChange={(e) => select(Number(e.target.value))}>
                  <option value={0}>Free camera</option>
                  {frame.roster.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <svg
                className="observer-map"
                tabIndex={0}
                role="img"
                aria-label="Spectator camera. Drag or use arrow keys to pan."
                viewBox={'' + (frame.x - 850) + ' ' + (frame.y - 550) + ' 1700 1100'}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  drag.current = { x: e.clientX, y: e.clientY }
                }}
                onPointerUp={() => {
                  drag.current = null
                }}
                onPointerMove={(e) => {
                  if (!drag.current || !camera.current) return
                  const box = e.currentTarget.getBoundingClientRect()
                  select(0)
                  camera.current = {
                    x: camera.current.x + ((drag.current.x - e.clientX) * 1700) / box.width,
                    y: camera.current.y + ((drag.current.y - e.clientY) * 1100) / box.height,
                  }
                  drag.current = { x: e.clientX, y: e.clientY }
                }}
                onKeyDown={(e) => {
                  const p = camera.current
                  if (!p || !['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key))
                    return
                  e.preventDefault()
                  select(0)
                  camera.current = {
                    x: p.x + (e.key === 'ArrowRight' ? 180 : e.key === 'ArrowLeft' ? -180 : 0),
                    y: p.y + (e.key === 'ArrowDown' ? 180 : e.key === 'ArrowUp' ? -180 : 0),
                  }
                }}
              >
                <ObserverScene frame={frame} />
              </svg>
              <p>
                Host tick {frame.tick} · {frame.roster.length} visible organisms
              </p>
              <h4>Leaderboard</h4>
              <ol>
                {frame.roster.slice(0, 10).map((p) => (
                  <li key={p.id}>
                    {p.name} · {p.mass} mass
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <p>Opening camera…</p>
          )}
          <button
            onClick={() => {
              watch('')
              show(null)
            }}
          >
            Exit spectator mode
          </button>
        </>
      ) : (
        <>
          <p>
            The host must allow spectators. Use the room invitation to watch or follow a player.
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              const d = new FormData(e.currentTarget)
              try {
                const { viewId } = await field<{ viewId: string }>('watch', {
                  code: String(d.get('code')).trim().toUpperCase(),
                  password: d.get('password'),
                })
                fail('')
                camera.current = null
                select(0)
                watch(viewId)
              } catch (e) {
                fail((e as Error).message)
              }
            }}
          >
            <label>
              Invitation code
              <input name="code" required maxLength={6} minLength={6} />
            </label>
            <label>
              Room password
              <input name="password" type="password" autoComplete="off" maxLength={64} />
            </label>
            <button>Watch arena</button>
          </form>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
