import { useEffect, useState } from 'react'
import type { PresentationSettings } from '../game/preferences'
import type { ArenaAudio } from '../audio/arena-audio'
import { OnlineSession } from '../network/online-session'
import type { ArenaEntry } from '../network/lobby'
import { Sandbox } from './Sandbox'
export default function OnlineArena({
  nickname,
  entry,
  ...props
}: {
  entry: ArenaEntry
  nickname: string
  settings: PresentationSettings
  audio: ArenaAudio
  onExit: () => void
  playAgain: () => void
}) {
  const [session] = useState(() => new OnlineSession(nickname, entry))
  useEffect(() => {
    let mounted = true
    queueMicrotask(() => {
      if (mounted) void session.connect()
    })
    return () => {
      mounted = false
      session.dispose()
    }
  }, [session])
  return (
    <Sandbox
      {...props}
      supplied={session}
      retry={
        entry.kind === 'competitive'
          ? props.playAgain
          : entry.kind === 'quick'
            ? () => void session.connect()
            : undefined
      }
    />
  )
}
