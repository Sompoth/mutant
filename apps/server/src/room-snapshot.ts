import {
  networkConfig as net,
  arenaConfig,
  evolutionConfig,
  speciesRules,
} from '@mutant-io/game-config'
import {
  groupCenter,
  isHidden,
  toolInView,
  pulseInView,
  activeAbility,
  type Arena,
  type ArenaEvent,
  type Entity,
  type Player,
  type Point,
} from '@mutant-io/simulation'
import { ARENA_PROTOCOL, type ArenaSnapshot, type FoodMove } from '@mutant-io/shared'

function phaseForm(species: Player['species'] | undefined) {
  return !!species && speciesRules[species].ability.effect === 'phase'
}
function hiddenFrom(arena: Arena, body: Entity, owner: number) {
  return (
    body.kind === 'cell' &&
    body.owner !== owner &&
    isHidden(arena.players.get(body.owner), arena.tick)
  )
}

/** Only bodies admitted by this server-side predicate may reach a subscriber. */
export function visibleTo(
  arena: Arena,
  body: Entity,
  owner: number,
  center: Point,
  extent: number,
) {
  if (hiddenFrom(arena, body, owner)) return false
  return (
    (body.kind === 'cell' && body.owner === owner) ||
    (Math.abs(body.x - center.x) <= extent + body.radius &&
      Math.abs(body.y - center.y) <= extent + body.radius)
  )
}
function actionReceipt(kind: ArenaEvent['kind']) {
  return (
    kind === 'evolve' ||
    kind === 'split' ||
    kind === 'eject' ||
    kind === 'tool' ||
    kind === 'ability-start'
  )
}

export class InterestView {
  constructor(private readonly reconnectSeconds: number = net.graceSeconds) {}
  readonly visibleOwners = new Set<number>()
  private lastFrameTick = -1
  private known = new Map<number, Entity>()
  private next = new Map<number, Entity>()
  private restingHazards = new Map<number, Point & { mass: number; radius: number }>()
  private restingCells = new Map<
    number,
    Point & {
      mass: number
      radius: number
      mergeAt: number
      bornAt: number
      birthX: number
      birthY: number
    }
  >()
  private center: Point = { x: 0, y: 0 }
  baseline = true
  readonly events: ArenaEvent[] = []
  collect(arena: Arena, player: Player, events: readonly ArenaEvent[], inputSeq?: number) {
    if (!events.length) return
    if (!player.cells.size) {
      const death = events.find((e) => e.kind === 'death' && e.owner === player.id)
      if (death) this.center = { x: death.x, y: death.y }
    }
    const { center, extent } = this.area(player)
    for (const source of events) {
      let event = source
      const own = event.owner === player.id
      if (!own) {
        if (
          arena.mode.respawn !== 'per-life' &&
          !player.cells.size &&
          (arena.mode.survival || event.victimOwner !== player.id)
        )
          continue
        if (isHidden(arena.players.get(event.owner), arena.tick)) continue
        if (event.pulses) {
          const pulses = event.pulses.filter((p) => pulseInView(p, center, extent, extent))
          const first = pulses[0]
          if (!first) continue
          event = { ...event, ...first, fromX: first.x, fromY: first.y, pulses }
        }
        const visible =
          event.kind === 'tool'
            ? toolInView(event, center, extent, extent)
            : Math.abs(event.x - center.x) < extent && Math.abs(event.y - center.y) < extent
        if (!visible && event.victimOwner !== player.id) continue
      }
      if (this.events.length >= net.maxEventsPerFrame) {
        if (!own && event.victimOwner !== player.id) continue
        let replace = this.events.findIndex(
          (e) => e.owner !== player.id && e.victimOwner !== player.id,
        )
        if (replace < 0 && actionReceipt(event.kind))
          replace = this.events.findIndex((e) => !actionReceipt(e.kind))
        if (replace < 0) continue
        this.events.splice(replace, 1)
      }
      if (own && inputSeq !== undefined && !event.pickup && actionReceipt(event.kind)) {
        this.events.push({ ...event, inputSeq })
      } else if (!own && event.kind === 'split') {
        // The predicted child identity and its launch point belong to the acting seat.
        this.events.push({ ...event, sourceId: event.cellId, fromX: event.x, fromY: event.y })
      } else this.events.push(event)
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
    if (player.cells.size || arena.mode.respawn === 'per-life')
      arena.index.queryInto(
        nearby,
        center.x - extent,
        center.y - extent,
        center.x + extent,
        center.y + extent,
      )
    for (const c of player.cells) nearby.set(c.id, c)
    const bodies: Entity[] = [],
      movedFood: FoodMove[] = [],
      guards = new Set<number>()
    this.visibleOwners.clear()
    for (const body of nearby.values()) {
      // queryInto has already intersected the actual disc bounds with this seat's area.
      if (hiddenFrom(arena, body, player.id)) {
        nearby.delete(body.id)
        if (!distortion)
          for (const own of player.cells)
            if (Math.hypot(body.x - own.x, body.y - own.y) <= evolutionConfig.distortionRadius) {
              distortion = true
              break
            }
        continue
      }
      if (body.kind === 'hazard') {
        const last = this.restingHazards.get(body.id)
        if (body.vx || body.vy) this.restingHazards.delete(body.id)
        else {
          if (
            !this.baseline &&
            last?.x === body.x &&
            last.y === body.y &&
            last.mass === body.mass &&
            last.radius === body.radius
          )
            continue
          this.restingHazards.set(body.id, {
            x: body.x,
            y: body.y,
            mass: body.mass,
            radius: body.radius,
          })
        }
      }
      if (body.kind === 'cell') {
        this.visibleOwners.add(body.owner)
        if ((arena.players.get(body.owner)?.protectedUntil ?? 0) > arena.tick)
          guards.add(body.owner)
        if (
          body.vx ||
          body.vy ||
          body.impulseX ||
          body.impulseY ||
          body.previousX !== body.x ||
          body.previousY !== body.y
        )
          this.restingCells.delete(body.id)
        else {
          const last = this.restingCells.get(body.id)
          if (
            !this.baseline &&
            last?.x === body.x &&
            last.y === body.y &&
            last.mass === body.mass &&
            last.radius === body.radius &&
            last.bornAt === body.bornAt &&
            last.birthX === body.birthX &&
            last.birthY === body.birthY &&
            last.mergeAt === body.mergeAt
          )
            continue
          this.restingCells.set(body.id, {
            x: body.x,
            y: body.y,
            mass: body.mass,
            radius: body.radius,
            bornAt: body.bornAt,
            birthX: body.birthX,
            birthY: body.birthY,
            mergeAt: body.mergeAt,
          })
        }
      }
      if (body.kind === 'food' && !this.baseline && this.known.has(body.id)) {
        if ((body.movedAt ?? -1) > this.lastFrameTick) movedFood.push([body.id, body.x, body.y])
        continue
      }
      if (
        body.kind === 'cell' &&
        body.owner !== player.id &&
        (phaseForm(
          arena.players.get(body.owner)?.fieldSpecies ?? arena.players.get(body.owner)?.species,
        ) ||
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
    if (arena.mode.teamSize > 1) self.bestRank = null
    const forms: ArenaSnapshot['forms'] = []
    for (const id of this.visibleOwners) {
      const p = arena.players.get(id)
      if (p && (p.species || p.fieldSpecies) && id !== player.id)
        forms.push({
          id,
          species: p.species,
          ...(p.fieldSpecies ? { fieldSpecies: p.fieldSpecies } : {}),
          revealedUntil: p.revealedUntil,
          abilityStartedAt: p.abilityStartedAt,
          abilityUntil: p.abilityUntil,
          ...(activeAbility(p, arena.tick)?.effect === 'dash' ? { abilityAim: p.abilityAim } : {}),
        })
    }
    const events: ArenaEvent[] = []
    for (const event of this.events.splice(0)) {
      if (event.owner !== player.id) {
        if (
          arena.mode.respawn !== 'per-life' &&
          !player.cells.size &&
          (arena.mode.survival || event.victimOwner !== player.id)
        )
          continue
        if (isHidden(arena.players.get(event.owner), arena.tick)) continue
        if (event.kind === 'ability-end' && phaseForm(event.species)) {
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
