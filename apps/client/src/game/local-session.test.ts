import { expect, it } from 'vitest'
import { arenaConfig as rules, counterTools, counterToolStartingUses } from '@mutant-io/game-config'
import { groupCenter } from '@mutant-io/simulation'
import { LocalSession } from './local-session'

it('follows the mass-weighted group with a smooth zoom across growth and resize', () => {
  const session = new LocalSession()
  session.frame(50, 1440, 900)
  const initial = { ...session.camera }
  session.setMass(200)
  session.frame(16, 1440, 900)
  const growing = session.camera.zoom
  expect(growing).toBeLessThan(initial.zoom)
  session.action('split')
  for (let i = 0; i < 30; i++) session.frame(50, 1440, 900)
  const center = groupCenter(session.world.player)
  expect(session.camera.x).toBeCloseTo(center.x, -1)
  const beforeResize = { ...session.camera }
  session.frame(16, 390, 844)
  expect(session.camera.zoom).toBeLessThan(beforeResize.zoom)
  expect(Math.abs(session.camera.x - beforeResize.x)).toBeLessThan(3)
  expect(Math.abs(session.camera.y - beforeResize.y)).toBeLessThan(3)
  expect(session.camera.zoom).toBeLessThan(growing)
})

it('centers the same draw on the interpolated owner while keeping zoom smooth', () => {
  const session = new LocalSession()
  session.frame(34, 1366, 768)
  session.direction(1, 0)
  session.action('split')
  for (let i = 0; i < 35; i++) {
    session.frame(1000 / 144, 1366, 768)
    let x = 0,
      y = 0,
      mass = 0
    for (const c of session.displayCells()) {
      const p = session.positionOf(c, session.clock.alpha)
      x += p.x * c.mass
      y += p.y * c.mass
      mass += c.mass
    }
    expect(session.camera.x).toBeCloseTo(x / mass, 7)
    expect(session.camera.y).toBeCloseTo(y / mass, 7)
  }
})
it('uses actions once across catch-up ticks and starts a fresh reproducible world on explicit reset', () => {
  const session = new LocalSession()
  session.action('split')
  session.action('eject')
  session.frame(10_000, 800, 600)
  expect(session.world.arena.tick).toBe(rules.maxCatchUpTicks)
  expect(session.world.player.cells.size).toBe(2)
  expect(session.world.arena.pellets.size).toBe(2)
  expect(session.getSnapshot().dropped).toBeGreaterThan(0)
  session.reset(77)
  const first = [...session.world.arena.entities.values()]
  expect(session.world.arena.tick).toBe(0)
  expect(session.getSnapshot().dropped).toBe(0)
  session.spawn('threat')
  session.reset(77)
  expect([...session.world.arena.entities.values()]).toEqual(first)
})

it('buffers a second quick split, repeats held eject and clears pending presses on loss of focus', () => {
  const session = new LocalSession()
  session.setMass(160)
  session.action('split')
  session.frame(34, 800, 600)
  session.action('split')
  expect(session.world.player.cells.size).toBe(2)
  for (let i = 0; i < 11; i++) session.frame(34, 800, 600)
  expect(session.world.player.cells.size).toBe(4)
  let ejections = 0
  session.onFeedback((e) => {
    if (e.kind === 'eject' && e.owner === session.world.player.id) ejections++
  })
  session.holdEject(true)
  for (let i = 0; i < 12; i++) session.frame(34, 800, 600)
  expect(ejections).toBeGreaterThan(4)
  session.action('eject')
  session.stop()
  const released = ejections
  for (let i = 0; i < 18; i++) session.frame(34, 800, 600)
  expect(ejections).toBe(released)
})

it('keeps ejection held until the last input is released', () => {
  const session = new LocalSession()
  session.holdEject(true)
  session.holdEject(true, 'pointer')
  session.holdEject(false)
  session.frame(34, 800, 600)
  expect(session.world.arena.pellets.size).toBe(1)
  session.holdEject(false, 'pointer')
  for (let i = 0; i < 6; i++) session.frame(34, 800, 600)
  expect(session.world.arena.pellets.size).toBe(1)
})

it('queues each explicit refill once and clears pending purchases on reset', () => {
  const session = new LocalSession()
  session.setMass(60)
  session.buyTool('dust')
  session.buyTool('wave')
  session.buyTool('dust')
  session.frame(150, 800, 600)
  const { player, arena } = session.world
  expect(player.toolCharges).toEqual({
    dust: counterToolStartingUses + 2 * counterTools.dust.pack.uses,
    wave: counterToolStartingUses + counterTools.wave.pack.uses,
    disruptor: counterToolStartingUses,
  })
  expect(arena.massFlow.toolSpent).toBe(
    2 * counterTools.dust.pack.cost + counterTools.wave.pack.cost,
  )
  expect(player.toolReadyAt).toEqual({})
  session.buyTool('disruptor')
  session.reset(77)
  session.frame(150, 800, 600)
  expect(session.world.arena.massFlow.toolSpent).toBe(0)
  expect(session.world.player.toolCharges.disruptor).toBe(counterToolStartingUses)
})

it('reports the purchase floor and retains prepaid charges after mass loss', () => {
  const session = new LocalSession()
  session.setMass(310)
  session.setMass(15)
  session.evolve('predator')
  expect(session.getSnapshot().notice).toContain('22 current mass')
  expect(session.world.arena.massFlow.abilitySpent).toBe(0)
  session.setMass(22)
  session.evolve('predator')
  session.frame(34, 800, 600)
  session.activateAbility()
  session.frame(34, 800, 600)
  expect(session.world.player.charges.predator).toBe(2)
  expect(session.world.arena.massFlow.abilitySpent).toBe(12)
})

it('publishes the completed mass debit in the firing frame of each held eject volley', () => {
  const session = new LocalSession()
  let fired = false
  let volleys = 0
  session.onFeedback((event) => {
    if (event.owner === session.world.player.id && event.kind === 'eject') fired = true
  })
  session.action('eject')
  session.holdEject(true)
  for (let frame = 0; frame < 30; frame++) {
    session.frame(16, 1440, 900)
    if (fired) {
      expect(session.getSnapshot().mass).toBe(Math.round(groupCenter(session.world.player).mass))
      volleys++
      fired = false
    }
  }
  expect(volleys).toBe(3)
})

it('shows F-key reactions from the current pack once per cooldown and mutes only others', async () => {
  const { reactionSlot } = await import('../input/arena-input')
  expect(reactionSlot({ code: 'F1', shiftKey: false })).toBe(0)
  expect(reactionSlot({ code: 'F10', shiftKey: false })).toBe(9)
  expect(reactionSlot({ code: 'F3', shiftKey: true })).toBeUndefined()
  expect(reactionSlot({ code: 'F11', shiftKey: false })).toBeUndefined()
  const session = new LocalSession()
  session.frame(34, 1366, 768)
  const self = session.world.player.id
  session.react(0)
  expect(session.getSnapshot().reactionsShown).toEqual([
    expect.objectContaining({ owner: self, local: true, glyph: '😄', label: 'Happy' }),
  ])
  // A second reaction inside the cooldown is ignored.
  session.cycleReactionPack()
  expect(session.getSnapshot().reactionPack).toBe(1)
  session.react(0)
  expect(session.reactionOf(self)?.reaction).toBe('happy')
  session.reactionsMuted = true
  expect(session.reactionOf(self)?.reaction).toBe('happy')
})
