import { counterToolIds, counterTools } from '@mutant-io/game-config'
import type { GameSession } from '../game/session'

function editing(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    Boolean(target.closest('dialog[open], input, select, textarea, [contenteditable="true"]'))
  )
}

export function attachArenaInput(surface: HTMLElement, session: GameSession) {
  const abort = new AbortController()
  const options = { signal: abort.signal }
  const keys = new Set<string>()
  const clear = () => {
    keys.clear()
    session.stop()
  }
  const move = () => {
    const wasd = session.controlMode === 'wasd'
    const key = (arrow: string, letter: string) =>
      Number(keys.has(arrow) || (wasd && keys.has(letter)))
    session.direction(
      key('ArrowRight', 'KeyD') - key('ArrowLeft', 'KeyA'),
      key('ArrowDown', 'KeyS') - key('ArrowUp', 'KeyW'),
    )
  }
  const movementKey = (code: string) =>
    ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(code) ||
    (session.controlMode === 'wasd' && ['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(code))
  function aim(e: PointerEvent) {
    if (e.pointerType === 'touch' || editing(document.activeElement)) return
    const rect = surface.getBoundingClientRect()
    session.aimAtScreenOffset(
      e.clientX - rect.left - rect.width / 2,
      e.clientY - rect.top - rect.height / 2,
      !keys.size,
    )
  }
  surface.addEventListener('pointermove', aim, options)
  surface.addEventListener(
    'pointerdown',
    (e) => {
      surface.focus({ preventScroll: true })
      if (e.pointerType === 'touch') session.clearCursor()
      else aim(e)
    },
    options,
  )
  window.addEventListener(
    'keydown',
    (e) => {
      if (editing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return
      if (movementKey(e.code)) {
        keys.add(e.code)
        move()
      } else if (e.code === 'KeyE') {
        if (!e.repeat) session.cycleAbility()
      } else if (e.code === 'KeyQ') {
        if (!e.repeat) session.activateAbility()
      } else if (
        e.code === 'Space' ||
        e.code === (session.controlMode === 'wasd' ? 'KeyF' : 'KeyW')
      ) {
        if (
          e.code === 'Space' &&
          e.target instanceof HTMLElement &&
          e.target.closest('button, summary')
        )
          return
        if (!e.repeat) {
          session.action(e.code === 'Space' ? 'split' : 'eject')
          if (e.code !== 'Space') session.holdEject(true)
        }
      } else {
        const tool = counterToolIds.find(
          (id) =>
            e.code === 'Digit' + counterTools[id].key || e.code === 'Numpad' + counterTools[id].key,
        )
        if (!tool) return
        if (!e.repeat) session.useTool(tool)
      }
      e.preventDefault()
    },
    options,
  )
  window.addEventListener(
    'keyup',
    (e) => {
      if (e.code === (session.controlMode === 'wasd' ? 'KeyF' : 'KeyW')) session.holdEject(false)
      if (keys.delete(e.code)) move()
    },
    options,
  )
  window.addEventListener(
    'blur',
    () => {
      if (keys.size) {
        keys.clear()
        session.direction(0, 0)
      }
      session.releaseEject()
    },
    options,
  )
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) clear()
    },
    options,
  )
  document.addEventListener(
    'focusin',
    (e) => {
      if (editing(e.target)) session.releaseEject()
    },
    options,
  )
  return () => {
    clear()
    abort.abort()
  }
}

export function attachJoystick(surface: HTMLElement, session: GameSession) {
  const controller = new AbortController()
  const options = { signal: controller.signal }
  let pointer: number | null = null
  function steer(event: PointerEvent) {
    if (event.pointerId !== pointer) return
    const rect = surface.getBoundingClientRect()
    const range = rect.width * 0.32
    const dx = (event.clientX - rect.x - rect.width / 2) / range
    const dy = (event.clientY - rect.y - rect.height / 2) / range
    const scale = Math.max(1, Math.hypot(dx, dy)),
      x = dx / scale,
      y = dy / scale
    session.direction(x, y)
    surface.style.setProperty('--stick-x', x * range + 'px')
    surface.style.setProperty('--stick-y', y * range + 'px')
  }
  function clear() {
    if (pointer === null) return
    pointer = null
    surface.style.removeProperty('--stick-x')
    surface.style.removeProperty('--stick-y')
    session.direction(0, 0)
  }
  function release(event: PointerEvent) {
    if (event.pointerId === pointer) clear()
  }
  surface.addEventListener(
    'pointerdown',
    (event) => {
      if (pointer !== null) return
      pointer = event.pointerId
      session.clearCursor()
      surface.setPointerCapture(pointer)
      steer(event)
    },
    options,
  )
  surface.addEventListener('pointermove', steer, options)
  surface.addEventListener('lostpointercapture', release, options)
  surface.addEventListener('pointerup', release, options)
  surface.addEventListener('pointercancel', release, options)
  window.addEventListener('blur', clear, options)
  return () => {
    clear()
    controller.abort()
  }
}
