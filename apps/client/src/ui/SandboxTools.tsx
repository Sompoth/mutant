import { useState } from 'react'
import { sandboxConfig } from '@mutant-io/game-config'
import type { LocalSession } from '../game/local-session'

export function SandboxTools({ session }: { session: LocalSession }) {
  const state = session.getSnapshot()
  const [mass, setMass] = useState('100'),
    [seed, setSeed] = useState(String(state.seed))
  return (
    <details className="sandbox-tools hud-panel">
      <summary>
        Lab tools <span className="dev-badge">DEV</span>
      </summary>
      <div className="tool-body">
        <div className="tool-pair">
          <button onClick={() => session.spawn('food')}>Place food</button>
          <button onClick={() => session.spawn('hazard')}>Place hazard</button>
        </div>
        <div className="tool-pair">
          <button onClick={() => session.spawn('prey')}>Small dummy</button>
          <button onClick={() => session.spawn('threat')}>Large dummy</button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            session.setMass(Number(mass))
          }}
        >
          <label>
            Player mass
            <input
              type="number"
              min="1"
              max={sandboxConfig.maxToolMass}
              required
              value={mass}
              onChange={(e) => setMass(e.target.value)}
            />
          </label>
          <button>Set mass</button>
        </form>
        <div className="tool-checks">
          <label>
            <input
              type="checkbox"
              checked={state.bounds}
              onChange={() => session.toggleOverlay('bounds')}
            />{' '}
            Collision bounds
          </label>
          <label>
            <input
              type="checkbox"
              checked={state.buckets}
              onChange={() => session.toggleOverlay('buckets')}
            />{' '}
            Spatial buckets
          </label>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            session.reset(Number(seed))
          }}
        >
          <label>
            Seed
            <input
              type="number"
              min="0"
              max="4294967295"
              required
              value={seed}
              onChange={(e) => setSeed(e.target.value)}
            />
          </label>
          <button>Reset arena</button>
        </form>
        <dl className="tool-stats">
          <div>
            <dt>Arena tick</dt>
            <dd>
              <output aria-label="Arena tick">{state.tick}</output>
            </dd>
          </div>
          <div>
            <dt>Dropped time</dt>
            <dd>{state.dropped} ms</dd>
          </div>
          <div>
            <dt>Ejected pellets</dt>
            <dd>
              <output aria-label="Ejected pellets">{state.pellets}</output>
            </dd>
          </div>
          <div>
            <dt>Cells consumed</dt>
            <dd>
              <output aria-label="Cells consumed">{state.consumed}</output>
            </dd>
          </div>
        </dl>
        {state.message && !state.message.startsWith('Event ') && (
          <div className="tool-message" role="status">
            {state.message}
          </div>
        )}
      </div>
    </details>
  )
}
