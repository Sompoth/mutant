import { randomUUID } from 'node:crypto'
import { arenaConfig, bountyRules, simulationConfig } from '@mutant-io/game-config'
import { groupCenter, isHidden, ticksFor, type Arena, type Player } from '@mutant-io/simulation'
import type { PublicBounty } from '@mutant-io/shared'
import type { Admission, FieldGrant } from './progression/contracts.js'

interface Contestant {
  player: Player
  ready: boolean
  admission?: Admission
  life?: { award: (grant: FieldGrant) => void }
}
export type BountySettings = { [K in keyof typeof bountyRules]: number }
export class Bounties {
  private contract?: {
    owner: number
    born: number
    account: string | undefined
    id: string
    until: number
    food: number
  }
  private next = 0
  constructor(private rules: BountySettings = bountyRules) {}
  private close(tick: number) {
    delete this.contract
    this.next = tick + ticksFor(this.rules.cooldownSeconds)
  }
  depart(owner: number, tick: number) {
    if (this.contract?.owner === owner) this.close(tick)
  }
  publicState(arena: Arena): PublicBounty | undefined {
    const c = this.contract,
      p = c && arena.players.get(c.owner)
    if (!c || !p?.cells.size || isHidden(p, arena.tick)) return
    const center = groupCenter(p),
      step = arenaConfig.size / this.rules.gridDivisions
    return {
      owner: c.owner,
      until: c.until,
      survivalFood: this.rules.survivalFood,
      x: (Math.floor(center.x / step) + 0.5) / this.rules.gridDivisions,
      y: (Math.floor(center.y / step) + 0.5) / this.rules.gridDivisions,
    }
  }
  private revengeTick = -1
  revenge(arena: Arena, seats: Iterable<Contestant>) {
    if (this.revengeTick === arena.tick || !arena.events.some((e) => e.finish?.revenge)) return
    this.revengeTick = arena.tick
    const present = [...seats].filter(
      (s) =>
        s.ready &&
        s.admission &&
        arena.tick - s.player.bornAt >= ticksFor(this.rules.minimumLifeSeconds) &&
        s.player.foodEaten >= this.rules.minimumFood &&
        (s.player.cells.size || s.player.diedAt === arena.tick),
    )
    if (new Set(present.map((s) => s.admission!.account)).size < this.rules.minimumHumans) return
    for (const e of arena.events) {
      if (!e.finish?.revenge) continue
      const winner = present.find((s) => s.player.id === e.owner),
        loser = present.find((s) => s.player.id === e.victimOwner)
      if (
        winner?.admission &&
        loser?.admission &&
        winner.admission.account !== loser.admission.account
      )
        winner.life?.award({
          source: randomUUID(),
          role: 'revenge',
          opponent: loser.admission.account,
        })
    }
  }
  advance(arena: Arena, seats: Iterable<Contestant>) {
    const now = arena.tick,
      c = this.contract
    const victim = c && arena.players.get(c.owner)
    if (
      now < this.next ||
      (now % simulationConfig.ticksPerSecond && (!c || victim?.diedAt === null))
    )
      return
    const present = [...seats].filter((s) => s.ready),
      living = present.filter((s) => s.player.cells.size)
    const identity = (s: Contestant) => s.admission?.account ?? 'practice/' + s.player.id
    const rivals = new Set(living.map(identity))
    const eligible = (p: Player) =>
      now - p.bornAt >= ticksFor(this.rules.minimumLifeSeconds) &&
      p.foodEaten >= this.rules.minimumFood
    // Anonymous seats can play the hunt. They never qualify a durable payout.
    const fieldQualified = () =>
      new Set(
        present
          .filter(
            (s) =>
              s.admission &&
              eligible(s.player) &&
              (s.player.cells.size || s.player.id === c?.owner),
          )
          .map((s) => s.admission!.account),
      ).size >= this.rules.minimumHumans
    if (c) {
      const target = present.find((s) => s.player.id === c.owner)
      if (
        !target ||
        !victim ||
        victim.bornAt !== c.born ||
        c.account !== target.admission?.account
      ) {
        this.close(now)
        return
      }
      rivals.add(identity(target))
      if (rivals.size < this.rules.minimumHumans) {
        this.close(now)
        return
      }
      if (!victim.cells.size) {
        const hit = arena.events.find(
          (e) =>
            e.kind === 'consume' &&
            e.victimOwner === c.owner &&
            arena.events.some((d) => d.kind === 'death' && d.cellId === e.sourceId),
        )
        const hunter = hit && living.find((s) => s.player.id === hit.owner)
        if (
          c.account &&
          fieldQualified() &&
          hunter?.admission &&
          hunter.admission.account !== c.account &&
          eligible(hunter.player)
        )
          hunter.life?.award({ source: c.id, role: 'bounty-hunt', opponent: c.account })
        this.close(now)
      } else if (now >= c.until) {
        if (c.account && fieldQualified() && victim.foodEaten - c.food >= this.rules.survivalFood)
          target.life?.award({ source: c.id, role: 'bounty-survive' })
        this.close(now)
      }
      return
    }
    if (rivals.size < this.rules.minimumHumans) return
    const top = living
      .map((s) => ({ s, mass: groupCenter(s.player).mass }))
      .sort((a, b) => b.mass - a.mass || a.s.player.id - b.s.player.id)[0]
    if (
      !top ||
      top.mass < this.rules.minimumMass ||
      !eligible(top.s.player) ||
      isHidden(top.s.player, now)
    )
      return
    const p = top.s.player
    this.contract = {
      owner: p.id,
      born: p.bornAt,
      account: top.s.admission?.account,
      id: randomUUID(),
      until: now + ticksFor(this.rules.durationSeconds),
      food: p.foodEaten,
    }
  }
}
