import type { Page } from '@playwright/test'
import type { Cell, Entity, Player, Point } from '@mutant-io/simulation'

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
interface InspectedSession {
  world: { arena: { tick: number; entities: Map<number, Entity> }; player: Player }
  camera: Point & { zoom: number }
  clock: { alpha: number }
  network: { state: string; ping: number | null }
  replica: {
    remotePosition(e: Entity): Point
    remoteOffsets: Map<number, Point>
    clock: { displayTick: number; lastArrival: number }
    acknowledged: number
    pending: number
    correction: number | null
  }
  standings?: { rows: { id: number; bot?: boolean }[] }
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
export async function observeDraws(page: Page) {
  await page.locator('.arena-surface canvas').waitFor()
  await page.evaluate(() => {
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
    const probe = (window.duelTrace = {
      target: 0,
      draws: [] as DuelDraw[],
      owner: live.world.player.id,
      choose(peer: number) {
        const c = [...live.displayCells()].sort((a, b) => b.mass - a.mass)[0]
        if (!c) return null
        const near = [...live.world.arena.entities.values()]
        const bots = new Set(live.standings?.rows.filter((r) => r.bot).map((r) => r.id))
        const d = (e: Point) => Math.hypot(e.x - c.x, e.y - c.y)
        const victim = near
          .filter(
            (e): e is Cell =>
              e.kind === 'cell' &&
              e.owner !== peer &&
              bots.has(e.owner) &&
              !live.guards.has(e.owner) &&
              c.mass > 1.6 * e.mass &&
              d(sample(e).rendered) < Math.max(340, 5 * c.radius),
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
              eats: live.world.player.cellsEaten,
              mass: c.mass,
              id: c.id,
            }
          : null
      },
      cursor(target: number) {
        const c = live.world.arena.entities.get(target)
        if (!c) return null
        const p = c.kind === 'cell' ? sample(c).rendered : c
        const r = surface.getBoundingClientRect()
        return {
          x: Math.max(
            r.left + 3,
            Math.min(r.right - 3, r.left + r.width / 2 + (p.x - live.camera.x) * live.camera.zoom),
          ),
          y: Math.max(
            r.top + 3,
            Math.min(r.bottom - 3, r.top + r.height / 2 + (p.y - live.camera.y) * live.camera.zoom),
          ),
        }
      },
    })
    surface.querySelector('canvas')!.setAttribute('data-profile', '')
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
  })
  return page.evaluate(() => window.duelTrace.owner)
}
