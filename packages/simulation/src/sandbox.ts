import {
  arenaConfig as rules,
  sandboxConfig as practice,
  gameModes,
  modeFoodTarget,
} from '@mutant-io/game-config'
import { Arena } from './arena.js'

export function createSandbox(seed: number = rules.defaultSeed) {
  const mode = gameModes.practice
  const arena = new Arena(seed, modeFoodTarget(mode), mode.events, mode)
  const mid = arena.size / 2
  const player = arena.addPlayer({ x: mid, y: mid })
  arena.addPlayer({ x: mid + practice.preyOffsetX, y: mid }, practice.preyMass)
  arena.addPlayer(
    { x: mid + practice.threatOffsetX, y: mid + practice.threatOffsetY },
    practice.threatMass,
  )
  arena.addHazard({ x: mid, y: mid + practice.hazardOffsetY })
  const outsideStart = () => {
    let point = arena.randomPoint()
    while (Math.hypot(point.x - mid, point.y - mid) < practice.starterFoodRange)
      point = arena.randomPoint()
    return point
  }
  for (let i = 2; i < rules.dummyCount; i++)
    arena.addPlayer(outsideStart(), i % 2 ? practice.preyMass : practice.threatMass)
  for (let i = 1; i < mode.hazards; i++) arena.addHazard(outsideStart())
  const startRadius = [...player.cells][0]!.radius
  for (let i = 0; i < practice.starterFood; i++) {
    const angle = arena.random() * 2 * Math.PI
    const distance = 2 * startRadius + Math.sqrt(arena.random()) * practice.starterFoodRange
    arena.addFood({ x: mid + Math.cos(angle) * distance, y: mid + Math.sin(angle) * distance })
  }
  // A short food trail leads to the first edible practice opponent.
  for (let x = 2 * startRadius; x < practice.preyOffsetX; x += startRadius)
    arena.addFood({ x: mid + x, y: mid })
  while (arena.foodCount < arena.foodTarget) arena.addFood(outsideStart())
  return { arena, player }
}
