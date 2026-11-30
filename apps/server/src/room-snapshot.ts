import { networkConfig as net, arenaConfig } from '@mutant-io/game-config'
import {
  groupCenter,
  type Arena,
  type ArenaEvent,
  type Entity,
  type Player,
  type Point,
} from '@mutant-io/simulation'
import { ARENA_PROTOCOL, type ArenaSnapshot } from '@mutant-io/shared'

/** Only bodies admitted by this server-side predicate may reach a subscriber. */
export function visibleTo(body: Entity, owner: number, center: Point, extent: number) {
  return (
    (body.kind === 'cell' && body.owner === owner) ||
    (Math.abs(body.x - center.x) <= extent + body.radius &&
      Math.abs(body.y - center.y) <= extent + body.radius)
  )
}
export class InterestView {
  constructor(private readonly reconnectSeconds: number = net.graceSeconds) {}
  readonly visibleOwners = new Set<number>()
  private known = new Set<number>()
  private center: Point = { x: 0, y: 0 }
  baseline = true
  readonly events: ArenaEvent[] = []
  collect(player: Player, events: readonly ArenaEvent[]) {
    if (!events.length) return
    const { center, extent } = this.area(player)
    for (const event of events) {
      if (this.events.length >= net.maxEventsPerFrame) break
      if (
        event.owner === player.id ||
        (Math.abs(event.x - center.x) < extent && Math.abs(event.y - center.y) < extent)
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
    const nearby = new Map<number, Entity>()
    for (const body of arena.index.query(
      center.x - extent,
      center.y - extent,
      center.x + extent,
      center.y + extent,
    ))
      if (visibleTo(body, player.id, center, extent)) nearby.set(body.id, body)
    for (const c of player.cells) nearby.set(c.id, c)
    const bodies: Entity[] = [],
      guards = new Set<number>()
    this.visibleOwners.clear()
    for (const body of nearby.values()) {
      if (body.kind === 'cell') this.visibleOwners.add(body.owner)
      if (this.baseline || body.kind !== 'food' || !this.known.has(body.id)) bodies.push(body)
      if (body.kind === 'cell' && (arena.players.get(body.owner)?.protectedUntil ?? 0) > arena.tick)
        guards.add(body.owner)
    }
    const removed = Array.from(this.known).filter((id) => !nearby.has(id))
    this.known = new Set(nearby.keys())
    const { cells: _cells, ...self } = player
    void _cells
    const frame = {
      v: ARENA_PROTOCOL,
      tick: arena.tick,
      ack,
      baseline: this.baseline,
      ...(this.baseline ? { reconnectSeconds: this.reconnectSeconds } : {}),
      self,
      bodies,
      removed,
      events: this.events.splice(0),
      guards: [...guards],
    }
    this.baseline = false
    return frame
  }
}
