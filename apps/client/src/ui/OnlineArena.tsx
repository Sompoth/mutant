import { useEffect, useState } from 'react'
import type { PresentationSettings } from '../game/preferences'
import type { ArenaAudio } from '../audio/arena-audio'
import { OnlineSession } from '../network/online-session'
import { Sandbox } from './Sandbox'
export default function OnlineArena({
  nickname,
  ...props
}: {
  nickname: string
  settings: PresentationSettings
  audio: ArenaAudio
  onExit: () => void
}) {
  const [session] = useState(() => new OnlineSession(nickname))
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
  return <Sandbox {...props} supplied={session} retry={() => void session.connect()} />
}
