import { useRef, type MouseEvent, type PointerEvent } from 'react'

const outside = (el: HTMLElement, x: number, y: number) => {
  const r = el.getBoundingClientRect()
  return x < r.left || x > r.right || y < r.top || y > r.bottom
}

/**
 * Handlers that close a modal `<dialog>` when a click both starts and ends on its backdrop. A drag
 * that starts inside the dialog, such as selecting text, never closes it.
 */
export function useBackdropDismiss(close: () => void) {
  const armed = useRef(false)
  return {
    onPointerDown(event: PointerEvent<HTMLDialogElement>) {
      armed.current =
        event.target === event.currentTarget &&
        outside(event.currentTarget, event.clientX, event.clientY)
    },
    onClick(event: MouseEvent<HTMLDialogElement>) {
      const hit =
        armed.current &&
        event.target === event.currentTarget &&
        outside(event.currentTarget, event.clientX, event.clientY)
      armed.current = false
      if (hit) close()
    },
  }
}
