import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { Arena } from '@mutant-io/simulation'
import { bountyRules } from '@mutant-io/game-config'
import { Bounties } from '../src/bounties.js'
import type { FieldGrant } from '../src/progression/contracts.js'

function contest() {
  const arena = new Arena(72, 0),
    grants: FieldGrant[] = []
  const seats = [240, 200, 100].map((mass, i) => ({
    ready: true,
    admission: { account: randomUUID(), appearance: {} },
    life: { award: (g: FieldGrant) => grants.push(g) },
    player: arena.addPlayer({ x: 3000 + i * 500, y: 3000 }, mass),
  }))
  const hunts = new Bounties({
    ...bountyRules,
    minimumLifeSeconds: 0,
    minimumFood: 0,
    durationSeconds: 2,
    survivalFood: 1,
  })
  hunts.advance(arena, seats)
  return { arena, grants, seats, hunts }
}
it('tracks a dominant life, conceals phase and pays one active survival', () => {
  const { arena, grants, seats, hunts } = contest(),
    p = seats[0]!.player
  expect(hunts.publicState(arena)?.owner).toBe(p.id)
  p.species = 'phantom'
  p.abilityUntil = 20
  expect(hunts.publicState(arena)).toBeUndefined()
  p.foodEaten++
  for (let i = 0; i < 65; i++) {
    arena.step()
    hunts.advance(arena, seats)
  }
  expect(grants.map((g) => g.role)).toEqual(['bounty-survive'])
})
it('requires a final host defeat and three distinct qualified accounts', () => {
  for (const same of [false, true]) {
    const { arena, grants, seats, hunts } = contest(),
      target = seats[0]!.player,
      hunter = seats[1]!
    if (same) hunter.admission.account = seats[0]!.admission.account
    arena.setPlayerMass(hunter.player.id, 400)
    const body = [...hunter.player.cells][0]!
    body.x = 3000
    arena.index.update(body)
    arena.step()
    hunts.advance(arena, seats)
    hunts.advance(arena, seats)
    expect(target.diedAt).not.toBeNull()
    expect(grants.map((g) => g.role)).toEqual(same ? [] : ['bounty-hunt'])
  }
})

it('pays revenge only on a confirmed return kill with independent qualified witnesses', () => {
  const { arena, seats, hunts, grants } = contest(),
    killer = seats[0]!.player,
    p = seats[1]!.player
  arena.setPlayerMass(killer.id, 600)
  const target = [...p.cells][0]!
  target.x = 3000
  arena.index.update(target)
  arena.step()
  expect(p.diedAt).toBe(arena.tick)
  arena.respawn(p.id)
  arena.setPlayerMass(p.id, 1400)
  const back = [...p.cells][0]!
  back.x = 3000
  back.y = 3000
  arena.index.update(back)
  arena.step()
  expect(arena.events.some((e) => e.finish?.revenge)).toBe(true)
  hunts.revenge(arena, seats)
  hunts.revenge(arena, seats)
  expect(grants.map((g) => g.role)).toEqual(['revenge'])
})
