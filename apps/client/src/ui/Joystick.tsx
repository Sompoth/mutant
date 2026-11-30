import { useEffect, useRef } from 'react'
import type { LocalSession } from '../game/local-session'
import { attachJoystick } from '../input/arena-input'

export function Joystick({ session }: { session: LocalSession }) {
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
