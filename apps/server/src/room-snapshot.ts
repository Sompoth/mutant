import { networkConfig as net, arenaConfig, evolutionConfig } from '@mutant-io/game-config'
import {
  groupCenter,
  isHidden,
  toolInView,
  type Arena,
  type ArenaEvent,
  type Entity,
  type Player,
  type Point,
} from '@mutant-io/simulation'
import { ARENA_PROTOCOL, type ArenaSnapshot, type FoodMove } from '@mutant-io/shared'

/** Only bodies admitted by this server-side predicate may reach a subscriber. */
export function visibleTo(
  arena: Arena,
  body: Entity,
  owner: number,
  center: Point,
  extent: number,
) {
  if (
    body.kind === 'cell' &&
    body.owner !== owner &&
    isHidden(arena.players.get(body.owner), arena.tick)
  )
    return false
  return (
    (body.kind === 'cell' && body.owner === owner) ||
    (Math.abs(body.x - center.x) <= extent + body.radius &&
      Math.abs(body.y - center.y) <= extent + body.radius)
  )
}
export class InterestView {
  constructor(private readonly reconnectSeconds: number = net.graceSeconds) {}
  readonly visibleOwners = new Set<number>()
  private lastFrameTick = -1
  private known = new Map<number, Entity>()
  private next = new Map<number, Entity>()
  private restingHazards = new Map<number, Point>()
  private restingCells = new Map<number, Point & { mass: number; mergeAt: number }>()
  private center: Point = { x: 0, y: 0 }
  baseline = true
  readonly events: ArenaEvent[] = []
  collect(arena: Arena, player: Player, events: readonly ArenaEvent[]) {
    if (!events.length) return
    const { center, extent } = this.area(player)
    for (const event of events) {
      if (event.owner !== player.id && isHidden(arena.players.get(event.owner), arena.tick))
        continue
      if (this.events.length >= net.maxEventsPerFrame) {
        // A busy feeding tick must still confirm the owner's accepted cast on this frame.
        if (event.owner !== player.id || event.kind !== 'tool') continue
        const replace = this.events.findIndex((e) => e.kind !== 'tool' || e.owner !== player.id)
        if (replace < 0) continue
        this.events.splice(replace, 1)
      }
      if (
        event.owner === player.id ||
        (event.kind === 'tool'
          ? toolInView(event, center, extent, extent)
          : Math.abs(event.x - center.x) < extent && Math.abs(event.y - center.y) < extent)
      )
        this.events.push(event)
    }
  }
  private area(player: Player) {
    const group = groupCenter(player)
    if (group.mass) this.center = { x: group.x, y: group.y }
    let spread = 0
    for (const c of player.cells)
      spread = Math.max(spread, Math.hypot(c.x - this.center.x, c.y - this.center.y) + c.radius)
    const extent = Math.min(
      net.maxInterestRadius,
      Math.max(
        net.interestRadius,
        net.interestRadius *
          (Math.max(arenaConfig.startMass, group.mass) / arenaConfig.startMass) ** 0.23,
        spread * 2,
      ),
    )
    return { center: this.center, extent }
  }
  frame(arena: Arena, player: Player, ack: number): ArenaSnapshot {
    const { center, extent } = this.area(player)
    const nearby = this.next
    nearby.clear()
    let distortion = false
    arena.index.queryInto(
      nearby,
      center.x - extent,
      center.y - extent,
      center.x + extent,
      center.y + extent,
    )
    for (const body of nearby.values()) {
      if (visibleTo(arena, body, player.id, center, extent)) continue
      nearby.delete(body.id)
      if (
        !distortion &&
        body.kind === 'cell' &&
        isHidden(arena.players.get(body.owner), arena.tick)
      ) {
        for (const own of player.cells)
          if (Math.hypot(body.x - own.x, body.y - own.y) <= evolutionConfig.distortionRadius) {
            distortion = true
            break
          }
      }
    }
    for (const c of player.cells) nearby.set(c.id, c)
    const bodies: Entity[] = [],
      movedFood: FoodMove[] = [],
      guards = new Set<number>()
    this.visibleOwners.clear()
    for (const body of nearby.values()) {
      if (body.kind === 'hazard') {
        const last = this.restingHazards.get(body.id)
        if (body.vx || body.vy) this.restingHazards.delete(body.id)
        else {
          if (!this.baseline && last?.x === body.x && last.y === body.y) continue
          this.restingHazards.set(body.id, { x: body.x, y: body.y })
        }
      }
      if (body.kind === 'cell') {
        this.visibleOwners.add(body.owner)
        if ((arena.players.get(body.owner)?.protectedUntil ?? 0) > arena.tick)
          guards.add(body.owner)
        if (body.owner !== player.id) {
          if (body.vx || body.vy || body.impulseX || body.impulseY)
            this.restingCells.delete(body.id)
          else {
            const last = this.restingCells.get(body.id)
            if (
              !this.baseline &&
              last?.x === body.x &&
              last.y === body.y &&
              last.mass === body.mass &&
              last.mergeAt === body.mergeAt
            )
              continue
            this.restingCells.set(body.id, {
              x: body.x,
              y: body.y,
              mass: body.mass,
              mergeAt: body.mergeAt,
            })
          }
        }
      }
      if (body.kind === 'food' && !this.baseline && this.known.has(body.id)) {
        if ((body.movedAt ?? -1) > this.lastFrameTick) movedFood.push([body.id, body.x, body.y])
        continue
      }
      if (
        body.kind === 'cell' &&
        body.owner !== player.id &&
        (arena.players.get(body.owner)?.species === 'phantom' ||
          this.baseline ||
          !this.known.has(body.id))
      )
        bodies.push({
          ...body,
          previousX: body.x,
          previousY: body.y,
          birthX: body.x,
          birthY: body.y,
        })
      else bodies.push(body)
    }
    const removed: number[] = []
    for (const id of this.known.keys())
      if (!nearby.has(id)) {
        removed.push(id)
        this.restingHazards.delete(id)
        this.restingCells.delete(id)
      }
    this.next = this.known
    this.known = nearby
    const { cells: _cells, ...self } = player
    void _cells
    const forms: ArenaSnapshot['forms'] = []
    for (const id of this.visibleOwners) {
      const p = arena.players.get(id)
      if (p?.species && id !== player.id)
        forms.push({
          id,
          species: p.species,
          revealedUntil: p.revealedUntil,
          abilityStartedAt: p.abilityStartedAt,
          abilityUntil: p.abilityUntil,
          ...(p.species === 'predator' && p.abilityUntil > arena.tick
            ? { abilityAim: p.abilityAim }
            : {}),
        })
    }
    const events: ArenaEvent[] = []
    for (const event of this.events.splice(0)) {
      if (event.owner !== player.id) {
        if (isHidden(arena.players.get(event.owner), arena.tick)) continue
        if (event.kind === 'ability-end' && event.species === 'phantom') {
          const body = nearby.get(event.cellId)
          if (body) events.push({ ...event, x: body.x, y: body.y, fromX: body.x, fromY: body.y })
          continue
        }
      }
      events.push(event)
    }
    const frame = {
      v: ARENA_PROTOCOL,
      tick: arena.tick,
      ack,
      baseline: this.baseline,
      ...(this.baseline ? { reconnectSeconds: this.reconnectSeconds } : {}),
      worldEvent: arena.worldEvents.state,
      participation: arena.worldEvents.report(player.id),
      self,
      bodies,
      ...(movedFood.length ? { movedFood } : {}),
      removed,
      forms,
      distortion,
      events,
      guards: [...guards],
    }
    this.lastFrameTick = arena.tick
    this.baseline = false
    return frame
  }
}
