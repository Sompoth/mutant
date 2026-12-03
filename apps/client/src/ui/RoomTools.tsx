import { useState } from 'react'
import { signalLabels, type Signal } from '@mutant-io/shared'
import type { ConnectionStatus, GameSession } from '../game/session'
import { invitationUrl } from '../network/lobby'
import { FieldDialog } from './FieldDialog'
export function RoomTools({
  network,
  session,
  muted,
  mute,
}: {
  network: ConnectionStatus
  session: GameSession
  muted: boolean
  mute: () => void
}) {
  const [open, setOpen] = useState(false),
    [copied, setCopied] = useState(false)
  const info = network.privateRoom
  const url = info ? invitationUrl(info.code) : ''
  return (
    <>
      <button className="exit-field hud-panel" onClick={() => setOpen(true)}>
        {info ? 'Room & invite' : 'Quick messages'}
      </button>
      {open && (
        <FieldDialog title={info?.name ?? 'Quick messages'} close={() => setOpen(false)}>
          {info && (
            <>
              <p>
                {info.host ? 'You host this room.' : 'Private arena'} · Code{' '}
                <strong>{info.code}</strong>
              </p>
              <label>
                Invitation link
                <input readOnly value={url} onFocus={(e) => e.target.select()} />
              </label>
              <button
                className="practice-entry"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(url)
                    setCopied(true)
                  } catch {
                    const el = document.querySelector<HTMLInputElement>('dialog input[readonly]')
                    el?.focus()
                    el?.select()
                  }
                }}
              >
                {copied ? 'Copied' : 'Copy invitation'}
              </button>
            </>
          )}
          {info?.host && !!info.members?.length && (
            <fieldset>
              <legend>Room members</legend>
              {info.members.map((m) => (
                <div className="room-row" key={m.id}>
                  <strong>{m.name}</strong>
                  <button onClick={() => session.moderate?.('kick', m.id)}>Kick</button>
                  {m.canBan && <button onClick={() => session.moderate?.('ban', m.id)}>Ban</button>}
                </div>
              ))}
            </fieldset>
          )}
          <fieldset>
            <legend>Quick messages</legend>
            <div className="signal-buttons">
              {(Object.keys(signalLabels) as Signal[]).map((id) => (
                <button
                  className="practice-entry"
                  key={id}
                  onClick={() => {
                    session.sendSignal?.(id)
                    setOpen(false)
                  }}
                >
                  {signalLabels[id]}
                </button>
              ))}
            </div>
            <label>
              Mute quick messages
              <input type="checkbox" checked={muted} onChange={mute} />
            </label>
          </fieldset>
        </FieldDialog>
      )}
    </>
  )
}
