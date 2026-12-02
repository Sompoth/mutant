import { useEffect, useRef, type ButtonHTMLAttributes, type PointerEvent } from 'react'

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  activate: () => void
  hold?: (held: boolean) => void
}

/** Fire on contact, including a second finger while the joystick is held. */
export function ArenaActionButton({ activate, hold, ...props }: Props) {
  const contact = useRef<{ id: number; release: () => void } | null>(null)
  useEffect(() => () => contact.current?.release(), [])
  function release(event: PointerEvent<HTMLButtonElement>) {
    if (contact.current?.id !== event.pointerId) return
    contact.current.release()
    contact.current = null
  }
  return (
    <button
      {...props}
      type="button"
      onPointerDown={(event) => {
        if (event.currentTarget.disabled || event.button !== 0 || contact.current) return
        event.preventDefault()
        if (hold) {
          event.currentTarget.setPointerCapture(event.pointerId)
          contact.current = { id: event.pointerId, release: () => hold(false) }
        }
        activate()
        hold?.(true)
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onClick={(event) => {
        // Keyboard and assistive activation have no preceding pointer event.
        if (event.detail === 0) activate()
      }}
    />
  )
}
