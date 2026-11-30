export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 2
const initialCamera = { zoom: 1, x: 0, y: 0 }
export type CameraState = typeof initialCamera

/** Screen-space camera for the observation illustration; it never advances the simulation. */
export class FieldCamera {
  private state: CameraState = initialCamera
  private listeners = new Set<() => void>()
  get = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private publish(state: CameraState) {
    this.state = state
    this.listeners.forEach((listener) => listener())
  }
  zoomBy(amount: number, pivotX = 0, pivotY = 0) {
    const { x, y, zoom } = this.state
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round((zoom + amount) * 100) / 100))
    const ratio = next / zoom
    this.publish({ zoom: next, x: pivotX + (x - pivotX) * ratio, y: pivotY + (y - pivotY) * ratio })
  }
  panBy(dx: number, dy: number) {
    this.publish({ ...this.state, x: this.state.x + dx, y: this.state.y + dy })
  }
  reset() {
    this.publish(initialCamera)
  }
}

export function attachCameraInput(surface: HTMLElement, camera: FieldCamera) {
  const abort = new AbortController()
  const options = { signal: abort.signal }
  let pointer: { id: number; x: number; y: number } | undefined
  surface.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0 || pointer) return
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
      surface.setPointerCapture(event.pointerId)
      surface.classList.add('dragging')
    },
    options,
  )
  surface.addEventListener(
    'pointermove',
    (event) => {
      if (pointer?.id !== event.pointerId) return
      camera.panBy(event.clientX - pointer.x, event.clientY - pointer.y)
      pointer.x = event.clientX
      pointer.y = event.clientY
    },
    options,
  )
  const finish = () => {
    pointer = undefined
    surface.classList.remove('dragging')
  }
  surface.addEventListener('lostpointercapture', finish, options)
  surface.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault()
      if (event.deltaY === 0) return
      const rect = surface.getBoundingClientRect()
      camera.zoomBy(
        event.deltaY > 0 ? -0.05 : 0.05,
        event.clientX - rect.x - rect.width / 2,
        event.clientY - rect.y - rect.height / 2,
      )
    },
    { ...options, passive: false },
  )
  surface.addEventListener(
    'keydown',
    (event) => {
      const step = 30
      switch (event.key) {
        case 'ArrowLeft':
          camera.panBy(step, 0)
          break
        case 'ArrowRight':
          camera.panBy(-step, 0)
          break
        case 'ArrowUp':
          camera.panBy(0, step)
          break
        case 'ArrowDown':
          camera.panBy(0, -step)
          break
        case '+':
        case '=':
          camera.zoomBy(0.25)
          break
        case '-':
          camera.zoomBy(-0.25)
          break
        case 'Home':
          camera.reset()
          break
        default:
          return
      }
      event.preventDefault()
    },
    options,
  )
  return () => abort.abort()
}
