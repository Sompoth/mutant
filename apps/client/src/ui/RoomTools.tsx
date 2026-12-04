import { simulationConfig } from '@mutant-io/game-config'
import { useState } from 'react'
import { signalLabels, tacticalMessages, type Signal } from '@mutant-io/shared'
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
  const team = network.team
  const cooldown = team
    ? Math.max(
        0,
        Math.ceil((team.nextCallTick - session.world.arena.tick) / simulationConfig.ticksPerSecond),
      )
    : 0
  const info = network.privateRoom
  const url = info ? invitationUrl(info.code) : ''
  return (
    <>
      <button className="exit-field hud-panel" onClick={() => setOpen(true)}>
        {team ? 'Team signals' : info ? 'Room & invite' : 'Quick messages'}
      </button>
      {open && (
        <FieldDialog
          title={team ? 'Team signals' : (info?.name ?? 'Quick messages')}
          close={() => setOpen(false)}
        >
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
            <legend>{team ? 'Send to teammates' : 'Quick messages'}</legend>
            <div className="signal-buttons">
              {team
                ? tacticalMessages.map((message) => (
                    <button
                      key={message}
                      disabled={cooldown > 0}
                      className="practice-entry"
                      onClick={() => {
                        session.teamCall?.(message)
                        setOpen(false)
                      }}
                    >
                      {message}
                    </button>
                  ))
                : (Object.keys(signalLabels) as Signal[]).map((id) => (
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
            {cooldown > 0 && <small>Next signal in {cooldown}s</small>}
            {team &&
              network.match?.seats
                .filter((s) => s.side === team.side && s.owner !== session.world.player.id)
                .map((s) => (
                  <label key={s.owner}>
                    Mute {s.name}
                    <input
                      type="checkbox"
                      checked={team.muted.includes(s.owner)}
                      onChange={(e) => session.muteTeammate?.(s.owner, e.currentTarget.checked)}
                    />
                  </label>
                ))}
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
