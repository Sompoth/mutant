import type { ArenaWireFrame, OwnerState } from '@mutant-io/shared'
import type { ArenaPickup } from '@mutant-io/game-config'
import type { Page } from '@playwright/test'
import type { ArenaEvent, Cell, Entity, Player, Point } from '@mutant-io/simulation'

interface ViewedCell extends Point {
  id: number
  owner: number
  mass: number
  radius: number
  born: number
}
interface ViewedPose {
  interpolated: Point | null
  predicted: ViewedCell
  rendered: ViewedCell
  snapshot: ViewedCell | null
}
export interface DuelDraw {
  t: number
  tick: number
  membranes?: {
    id: number
    x: number
    y: number
    radius: number
    radiusX: number
    radiusY: number
    rotation: number
  }[]
  playout: number
  sinceArrival: number
  steering: { mode: string; x?: number; y?: number }
  hit: string | null
  ack: number
  pending: number
  correction: number | null
  rtt: number | null
  owner: number
  cells: ViewedPose[]
  rival: ViewedPose | null
  guards: number[]
  camera: Point & { zoom: number }
}
export interface ObservedConsume {
  tick: number
  attacker: number
  victim: number
  victimOwner: number
  radius: number
}
type FieldSample = {
  center: Point
  count: number
  mass: number
  stock: Player['toolCharges']
  field: Player['fieldSpecies']
  items: (Point & { id: number; pickup: ArenaPickup })[]
}
export type FieldFeedback = { event: ArenaEvent; at: number; drawnAt?: number; drawnFrame?: number }
export type FieldReceipt = {
  arrivedAt: number
  tick: number
  event: ArenaEvent
  center: Point
  count: number
  stock: Player['toolCharges']
  field: Player['fieldSpecies']
}
interface InspectedSession {
  room: { onMessage(type: 'frame', fn: (frame: ArenaWireFrame) => void): unknown }

  world: { arena: { tick: number; entities: Map<number, Entity> }; player: Player }
  camera: Point & { zoom: number }
  clock: { alpha: number }
  network: { state: string; ping: number | null; botCellsEaten: number }
  replica: {
    duelOwner(id: number): OwnerState | undefined
    remotePosition(e: Entity): Point
    remoteOffsets: Map<number, Point>
    clock: { displayTick: number; lastArrival: number }
    acknowledged: number
    pending: number
    correction: number | null
  }
  onFeedback(listener: (event: ArenaEvent) => void): () => void
  cursor: Point | null
  worldTarget(p: Point): Point
  currentSteering(): { mode: string; x?: number; y?: number }
  guards: Set<number>
  displayCells(): Iterable<Cell>
  authoritativeCell(c: Cell): Cell | undefined
  visualBody(c: Cell): Cell
  positionOf(c: Cell, alpha: number): Point
}
interface Fiber {
  return?: Fiber
  memoizedProps?: { supplied?: InspectedSession }
}
declare global {
  interface Window {
    duelTrace: {
      target: number
      draws: DuelDraw[]
      fieldReceipts: FieldReceipt[]
      fieldFeedback: FieldFeedback[]
      toolKeyTimes: Record<string, { at: number; frame: number }>
      fieldState(): FieldSample
      aim(): Point | null
      screen(point: Point): Point
      consumes: ObservedConsume[]
      graphics: { context: string; renderer: string | null }
      visible(id: number): { tick: number; present: boolean }
      owner: number
      choose(peer: number): {
        aim: number
        bot: boolean
        splitReach: boolean
        eats: number
        mass: number
        id: number
      } | null
      cursor(target: number): Point | null
    }
  }
}

/** Test-only, read-only inspection of the same session and positions used by Pixi.
 * This also works against the unchanged, minified shipping frontend. */
export async function observeDraws(page: Page, fieldReceipts = false) {
  await page.locator('.arena-surface canvas').waitFor()
  await page.evaluate((withFieldReceipts) => {
    // tsx preserves function names when serializing these test-only helpers into Chromium.
    Reflect.set(globalThis, '__name', (fn: unknown) => fn)
    const surface = document.querySelector<HTMLElement>('.arena-surface')!
    const key = Object.keys(surface).find((k) => k.startsWith('__reactFiber$'))
    let fiber = key ? (Reflect.get(surface, key) as Fiber) : undefined
    while (fiber && !fiber.memoizedProps?.supplied) fiber = fiber.return
    const live = fiber?.memoizedProps?.supplied
    if (!live) throw Error('Could not locate the online render session')
    const pack = (c: Cell, p: Point): ViewedCell => ({
      x: p.x,
      y: p.y,
      id: c.id,
      owner: c.owner,
      mass: c.mass,
      radius: c.radius,
      born: c.bornAt,
    })
    const sample = (c: Cell): ViewedPose => {
      const visual = live.visualBody(c),
        actual = live.authoritativeCell(c)
      const buffered = c.owner === live.world.player.id ? null : live.replica.remotePosition(c)
      const offset = live.replica.remoteOffsets.get(c.id)
      return {
        interpolated: buffered
          ? { x: buffered.x + (offset?.x ?? 0), y: buffered.y + (offset?.y ?? 0) }
          : null,
        predicted: pack(visual, visual),
        rendered: pack(visual, live.positionOf(visual, live.clock.alpha)),
        snapshot: actual ? pack(actual, actual) : null,
      }
    }
    const canvas = surface.querySelector('canvas')!
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    const vendor = gl?.getExtension('WEBGL_debug_renderer_info')
    const graphics = {
      context: gl ? String(gl.getParameter(gl.VERSION)) : 'unavailable',
      renderer: gl ? String(gl.getParameter(vendor?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)) : null,
    }
    const probe = (window.duelTrace = {
      graphics,
      fieldReceipts: [] as FieldReceipt[],
      fieldFeedback: [] as FieldFeedback[],
      toolKeyTimes: {} as Record<string, { at: number; frame: number }>,
      fieldState(): FieldSample {
        const own = live.world.player,
          state = live.replica.duelOwner(own.id) ?? own
        let x = 0,
          y = 0,
          mass = 0
        for (const body of own.cells) {
          const c = live.authoritativeCell(body) ?? body
          x += c.x * c.mass
          y += c.y * c.mass
          mass += c.mass
        }
        const items: FieldSample['items'] = []
        for (const e of live.world.arena.entities.values())
          if (e.kind === 'food' && e.pickup)
            items.push({ id: e.id, x: e.x, y: e.y, pickup: e.pickup })
        return {
          center: mass ? { x: x / mass, y: y / mass } : { x: 0, y: 0 },
          mass,
          count: own.cells.size,
          stock: { ...state.toolCharges },
          field: state.fieldSpecies,
          items,
        }
      },
      aim() {
        return live.cursor ? live.worldTarget(live.cursor) : null
      },
      screen(p: Point) {
        const r = surface.getBoundingClientRect(),
          x = (p.x - live.camera.x) * live.camera.zoom,
          y = (p.y - live.camera.y) * live.camera.zoom
        const scale = Math.min(
          1,
          (r.width / 2 - 16) / Math.max(1, Math.abs(x)),
          (r.height / 2 - 16) / Math.max(1, Math.abs(y)),
        )
        for (const factor of [1, 0.78, 0.55, 0.32, 0.16]) {
          const point = {
            x: r.left + r.width / 2 + x * scale * factor,
            y: r.top + r.height / 2 + y * scale * factor,
          }
          if (surface.contains(document.elementFromPoint(point.x, point.y))) return point
        }
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      },
      target: 0,
      draws: [] as DuelDraw[],
      consumes: [] as ObservedConsume[],
      visible(id: number) {
        return { tick: live.world.arena.tick, present: live.world.arena.entities.has(id) }
      },
      owner: live.world.player.id,
      choose(peer: number) {
        const c = [...live.displayCells()].sort((a, b) => b.mass - a.mass)[0]
        if (!c) return null
        const near = [...live.world.arena.entities.values()]
        // The field probe creates a private room with exactly two admitted human guests.
        const d = (e: Point) => Math.hypot(e.x - c.x, e.y - c.y)
        const victim = near
          .filter(
            (e): e is Cell =>
              e.kind === 'cell' &&
              e.owner !== peer &&
              e.owner !== c.owner &&
              !live.guards.has(e.owner) &&
              c.mass > 1.6 * e.mass &&
              d(sample(e).rendered) <= Math.max(900, 8 * c.radius),
          )
          .sort((a, b) => d(a) - d(b))[0]
        const hazards = near.filter(
          (e) =>
            e.kind === 'hazard' || (e.kind === 'cell' && e.owner !== c.owner && e.mass > c.mass),
        )
        const food = near
          .filter(
            (e) =>
              e.kind === 'food' &&
              hazards.every((h) => Math.hypot(h.x - e.x, h.y - e.y) > h.radius + c.radius + 22),
          )
          .sort((a, b) => d(a) - d(b))[0]
        const aim = victim ?? food
        return aim
          ? {
              aim: aim.id,
              bot: !!victim,
              splitReach:
                !!victim && c.mass > 2.65 * victim.mass && d(sample(victim).rendered) < 240,
              eats: live.network.botCellsEaten,
              mass: c.mass,
              id: c.id,
            }
          : null
      },
      cursor(target: number) {
        const c = live.world.arena.entities.get(target)
        if (!c) return null
        const p = c.kind === 'cell' ? sample(c).rendered : c
        return window.duelTrace.screen(p)
      },
    })
    let renderedFrames = 0
    const pendingDraws: FieldFeedback[] = []
    if (withFieldReceipts) {
      document.addEventListener(
        'keydown',
        (key) => {
          if (key.key === '1' || key.key === '2' || key.key === '3')
            probe.toolKeyTimes[key.key] = { at: performance.now(), frame: renderedFrames }
        },
        true,
      )
      live.room.onMessage('frame', (frame) => {
        for (const event of frame.events ?? [])
          if (event.pickup || event.kind === 'tool' || event.kind === 'split') {
            const { center, count, stock, field } = probe.fieldState()
            probe.fieldReceipts.push({
              arrivedAt: performance.now(),
              tick: frame.tick,
              event,
              center,
              count,
              stock,
              field,
            })
          }
        if (probe.fieldReceipts.length > 128)
          probe.fieldReceipts.splice(0, probe.fieldReceipts.length - 128)
      })
    }
    live.onFeedback((event) => {
      if (withFieldReceipts && event.owner === probe.owner && (event.pickup || event.tool)) {
        const entry = { event, at: performance.now() }
        probe.fieldFeedback.push(entry)
        pendingDraws.push(entry)
        if (probe.fieldFeedback.length > 128) probe.fieldFeedback.shift()
      }
      if (
        event.kind !== 'consume' ||
        event.provisional ||
        event.owner !== probe.owner ||
        event.sourceId === undefined ||
        event.victimOwner === undefined
      )
        return
      probe.consumes.push({
        tick: live.world.arena.tick,
        attacker: event.cellId,
        victim: event.sourceId,
        victimOwner: event.victimOwner,
        radius: event.radius,
      })
      if (probe.consumes.length > 64) probe.consumes.shift()
    })
    canvas.setAttribute('data-profile', '')
    let hit: string | null = null
    document.addEventListener(
      'pointermove',
      (event) => {
        const el = event.target as Element
        hit = el.tagName + '.' + (typeof el.className === 'string' ? el.className : '')
      },
      true,
    )
    surface.addEventListener('arena-profile', (event) => {
      renderedFrames++
      if (pendingDraws.length) {
        const now = performance.now()
        for (const sample of pendingDraws.splice(0)) {
          sample.drawnAt = now
          sample.drawnFrame = renderedFrames
        }
      }
      if (!probe.target || live.network?.state !== 'live') return
      const c = live.world.arena.entities.get(probe.target),
        clock = live.replica.clock
      const { membranes } = (event as CustomEvent<{ membranes?: DuelDraw['membranes'] }>).detail
      probe.draws.push({
        t: performance.timeOrigin + performance.now(),
        tick: live.world.arena.tick,
        owner: live.world.player.id,
        playout: clock.displayTick,
        ...(membranes ? { membranes } : {}),
        sinceArrival: performance.now() - clock.lastArrival,
        steering: live.currentSteering(),
        hit,
        ack: live.replica.acknowledged,
        pending: live.replica.pending,
        correction: live.replica.correction,
        rtt: live.network.ping,
        cells: Array.from(live.displayCells(), sample),
        rival: c?.kind === 'cell' ? sample(c) : null,
        guards: [...live.guards],
        camera: { ...live.camera },
      })
      if (probe.draws.length > 2400) probe.draws.splice(0, 300)
    })
  }, fieldReceipts)
  return page.evaluate(() => window.duelTrace.owner)
}
