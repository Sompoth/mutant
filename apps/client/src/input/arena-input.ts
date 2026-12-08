import {
  abilityKeys,
  counterToolIds,
  counterTools,
  speciesChoices,
  wasdAbilityKeys,
} from '@mutant-io/game-config'
import type { GameSession } from '../game/session'

function editing(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    Boolean(target.closest('dialog[open], input, select, textarea, [contenteditable="true"]'))
  )
}

/** F1 through F10 send the current pack's reactions. Shift+F3 stays with network diagnostics. */
export function reactionSlot(e: Pick<KeyboardEvent, 'code' | 'shiftKey'>) {
  const match = /^F([1-9]|10)$/.exec(e.code)
  return match && !e.shiftKey ? Number(match[1]) - 1 : undefined
}

export function attachArenaInput(surface: HTMLElement, session: GameSession) {
  const abort = new AbortController()
  const options = { signal: abort.signal }
  const held = new Set<string>()
  const clear = () => {
    held.clear()
    session.stop()
  }
  const move = () => {
    const wasd = session.controlMode === 'wasd'
    const key = (arrow: string, letter: string) =>
      Number(held.has(arrow) || (wasd && held.has(letter)))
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
      !held.size,
    )
  }
  surface.addEventListener('pointermove', aim, options)
  // Mouse: left button ejects mass (held for a stream), right button splits.
  surface.addEventListener(
    'pointerdown',
    (e) => {
      surface.focus({ preventScroll: true })
      if (e.pointerType === 'touch') {
        session.clearCursor()
        return
      }
      aim(e)
      if (e.button === 0) {
        try {
          surface.setPointerCapture?.(e.pointerId)
        } catch {
          // A synthetic or already released pointer cannot be captured; the click still ejects.
        }
        session.action('eject')
        session.holdEject(true, 'mouse')
        e.preventDefault()
      } else if (e.button === 2) {
        session.action('split')
        e.preventDefault()
      }
    },
    options,
  )
  const releaseMouse = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' && e.button === 0) session.holdEject(false, 'mouse')
  }
  surface.addEventListener('pointerup', releaseMouse, options)
  surface.addEventListener('pointercancel', releaseMouse, options)
  surface.addEventListener('lostpointercapture', () => session.holdEject(false, 'mouse'), options)
  surface.addEventListener('contextmenu', (e) => e.preventDefault(), options)
  window.addEventListener(
    'keydown',
    (e) => {
      if (editing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return
      const keys = session.controlMode === 'wasd' ? wasdAbilityKeys : abilityKeys
      const ability = speciesChoices.find((id) => e.code === 'Key' + keys[id])
      const reaction = reactionSlot(e)
      if (reaction !== undefined) {
        // Also keeps the browser's own F1 help, F5 reload and F7 caret browsing out of play.
        if (!e.repeat) session.react(reaction)
      } else if (e.code === 'Backquote' && !e.shiftKey) {
        if (!e.repeat) session.cycleReactionPack()
      } else if (movementKey(e.code)) {
        held.add(e.code)
        move()
      } else if (ability) {
        if (!e.repeat) session.castAbility(ability)
      } else if (e.code === 'Space') {
        if (e.target instanceof HTMLElement && e.target.closest('button, summary')) return
        if (!e.repeat) session.action('split')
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
      if (held.delete(e.code)) move()
    },
    options,
  )
  window.addEventListener(
    'blur',
    () => {
      if (held.size) {
        held.clear()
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
