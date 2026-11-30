import { arenaConfig } from '@mutant-io/game-config'
import { groupCenter, type Arena, type Player } from '@mutant-io/simulation'

export function regionAt(x: number, y: number) {
  if (y < arenaConfig.size / 3) return 'Glass Shoals'
  if (x > (arenaConfig.size * 2) / 3) return 'Violet Shelf'
  return 'Primordial Basin'
}

export function surveyArena(arena: Arena, local: Player) {
  const entries = Array.from(arena.players.values())
    .filter((p) => p.cells.size)
    .map((p) => {
      const center = groupCenter(p)
      return {
        id: p.id,
        local: p.id === local.id,
        name: p.id === local.id ? 'You' : 'Dummy ' + p.id.toString().padStart(2, '0'),
        mass: center.mass,
        x: center.x / arenaConfig.size,
        y: center.y / arenaConfig.size,
      }
    })
  entries.sort((a, b) => b.mass - a.mass || a.id - b.id)
  const rank = entries.findIndex((entry) => entry.local) + 1
  return {
    rank,
    population: entries.length,
    leaders: entries.slice(0, 3),
    contacts: entries.map((row) => ({ ...row, cells: arena.players.get(row.id)!.cells.size })),
  }
}
