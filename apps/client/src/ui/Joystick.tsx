import { useEffect, useRef } from 'react'
import type { GameSession } from '../game/session'
import { attachJoystick } from '../input/arena-input'

export function Joystick({ session }: { session: GameSession }) {
  const surface = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (surface.current) return attachJoystick(surface.current, session)
  }, [session])
  return (
    <div className="joystick" aria-label="Movement joystick" role="group" ref={surface}>
      <span />
    </div>
  )
}
