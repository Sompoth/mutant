import { useEffect, useState } from 'react'
import { Icon } from './Icons'

export function FullscreenButton() {
  const [active, setActive] = useState(Boolean(document.fullscreenElement))
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const update = () => {
      setActive(Boolean(document.fullscreenElement))
      setFailed(false)
    }
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])
  if (!document.fullscreenEnabled) return null
  const toggle = () => {
    const operation = active
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen()
    void operation.catch(() => setFailed(true))
  }
  const label = active ? 'Exit fullscreen' : 'Enter fullscreen'
  return (
    <>
      <button className="icon-button fullscreen" onClick={toggle} aria-label={label} title={label}>
        <Icon name={active ? 'minimize' : 'fullscreen'} size={16} />
      </button>
      {failed && (
        <span className="fullscreen-error" role="status">
          Fullscreen unavailable
        </span>
      )}
    </>
  )
}
