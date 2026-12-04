import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Icon } from './Icons'
export function FieldDialog({
  title,
  close,
  children,
  dismissOnBackdrop = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  dismissOnBackdrop?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId()
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="settings-dialog lobby-dialog"
      aria-labelledby={id}
      aria-modal="true"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(event) => {
        if (!dismissOnBackdrop || event.target !== event.currentTarget) return
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < left ||
          event.clientX > right ||
          event.clientY < top ||
          event.clientY > bottom
        )
          close()
      }}
    >
      <div className="settings-head">
        <h2 id={id}>{title}</h2>
        <button type="button" className="icon-button" aria-label="Close dialog" onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  )
}
