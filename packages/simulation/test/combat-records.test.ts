import { expect, it } from 'vitest'
import { Arena, ticksFor, type Player } from '../src/index.js'
import { CombatRecords } from '../src/combat-records.js'
const center = { x: 6000, y: 6000 }
function place(a: Arena, p: Player, x: number) {
  const c = [...p.cells][0]!
  c.x = x
  c.y = center.y
  a.index.update(c)
  return c
}
it('counts only final defeats, confirms multi-kills and recognizes the killer of the previous life', () => {
  const a = new Arena(3, 0),
    killer = a.addPlayer(center, 500),
    first = a.addPlayer(center),
    second = a.addPlayer(center)
  a.step()
  const hits = a.events.filter((e) => e.finish)
  expect(hits.map((e) => e.finish?.multi)).toEqual([1, 2])
  expect(killer.combat?.bestMulti).toBe(2)
  expect(second.diedAt).toBe(a.tick)
  expect(a.respawn(first.id)).toBe(true)
  a.setPlayerMass(first.id, 1000)
  place(a, first, center.x)
  a.step()
  expect(a.events.find((e) => e.finish)?.finish).toEqual({ streak: 1, multi: 1, revenge: true })
  expect(killer.diedAt).toBe(a.tick)
})
it('counts sustained real pursuit and separation once, ignores short contact and disconnected threats', () => {
  for (const mode of ['escape', 'brief', 'depart']) {
    const a = new Arena(1, 0),
      p = a.addPlayer(center),
      r = a.addPlayer({ x: center.x - 260, y: center.y }, 150),
      tracking = new CombatRecords()
    place(a, r, center.x - 260).vx = 60
    const sample = () => {
      a.tick += ticksFor(1)
      tracking.observe(a, p)
    }
    sample()
    if (mode !== 'brief') sample()
    if (mode === 'depart') a.removePlayer(r.id)
    else place(a, r, center.x - 680)
    for (let i = 0; i < 8; i++) sample()
    expect(p.combat?.escapes ?? 0).toBe(mode === 'escape' ? 1 : 0)
  }
})

it('charges the same marginal apex metabolism on a group with multiple cells', () => {
  for (const split of [false, true]) {
    const a = new Arena(7, 0)
    const p = a.addPlayer(center, 1700)
    if (split) a.step(new Map([[p.id, { steering: { mode: 'idle' }, split: true }]]))
    while (a.tick < 29) a.step()
    const before = [...p.cells].reduce((sum, c) => sum + c.mass, 0)
    const perCell = [...p.cells].reduce(
      (sum, c) => sum + (Math.max(0, c.mass - 240) * 0.004) / 30,
      0,
    )
    a.step()
    const after = [...p.cells].reduce((sum, c) => sum + c.mass, 0)
    const start = before - perCell
    expect(after).toBeCloseTo(start - start * 0.002 - (start - 1200) * 0.0015, 7)
  }
})
