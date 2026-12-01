import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'colyseus.js'
import { speciesRules } from '@mutant-io/game-config'
import { ARENA_PROTOCOL, PRIVATE_ARENA } from '@mutant-io/shared'
import { idleInput, type Cell, type Food } from '@mutant-io/simulation'
import { ArenaPeer } from '../../apps/server/test/peer.js'

// Play a private practice life using only the ordinary seat's visible bodies and sequenced controls.
const url = new URL(process.env.PLAYTEST_BASE_URL ?? 'https://localhost:18443')
assert.equal(url.protocol, 'https:')
const grant = await fetch(new URL('/arena-net/lobby/rooms', url), {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    name: 'Network verification',
    capacity: 2,
    bots: false,
    frequency: 'off',
    password: '',
  }),
})
assert.equal(grant.status, 200)
const { ticket } = (await grant.json()) as { ticket: string }
const sdk = new Client(url.origin.replace('https:', 'wss:') + '/arena-net')
const guest = new ArenaPeer(
  await sdk.create(PRIVATE_ARENA, { v: ARENA_PROTOCOL, nickname: 'Pack check', ticket }),
)
async function until(check: () => boolean, label: string) {
  const end = performance.now() + 15000
  while (!check() && performance.now() < end) await delay(100)
  assert(check(), label)
}
try {
  const rule = speciesRules.predator
  await until(() => !!guest.frame, 'private baseline')
  const start = performance.now()
  while (guest.frame!.self.peakMass < rule.unlockMass && performance.now() - start < 210000) {
    const entities = [...guest.bodies.values()]
    const own = entities
      .filter((b): b is Cell => b.kind === 'cell' && b.owner === guest.frame!.self.id)
      .sort((a, b) => b.mass - a.mass)[0]
    assert(own, 'living organism')
    const hazards = entities.filter((b) => b.kind === 'hazard')
    const food = entities
      .filter(
        (b): b is Food =>
          b.kind === 'food' &&
          hazards.every((h) => Math.hypot(h.x - b.x, h.y - b.y) > h.radius + own.radius + 20),
      )
      .sort(
        (a, b) => Math.hypot(a.x - own.x, a.y - own.y) - Math.hypot(b.x - own.x, b.y - own.y),
      )[0]
    assert(food, 'visible food')
    guest.input({ steering: { mode: 'target', x: food.x, y: food.y } })
    await delay(175)
  }
  assert(guest.frame!.self.peakMass >= rule.unlockMass, 'earned unlock mass through ordinary food')
  guest.input({ ...idleInput, evolve: 'predator' })
  await until(
    () => guest.frame?.self.charges.predator === rule.ability.charges,
    'purchased first pack',
  )
  guest.input({ ...idleInput, ability: true })
  await until(() => guest.frame?.self.charges.predator === rule.ability.charges - 1, 'spent charge')
  const readyAt = guest.frame!.self.abilityReadyAt
  guest.input({ ...idleInput, buyAbility: 'predator' })
  await until(
    () => guest.frame?.self.charges.predator === rule.ability.charges * 2 - 1,
    'authoritative refill',
  )
  assert.equal(guest.frame!.self.abilityReadyAt, readyAt)
  console.info(
    JSON.stringify({
      origin: url.origin,
      earnedPeak: guest.frame!.self.peakMass,
      foodEaten: guest.frame!.self.foodEaten,
      bought: rule.ability.name,
      usesAfterRefill: guest.frame!.self.charges.predator,
      cooldownPreserved: true,
      seconds: Math.round((performance.now() - start) / 1000),
    }),
  )
} finally {
  await guest.leave()
}
