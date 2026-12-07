/**
 * Measures gameplay coin income in a seeded public arena. Every AI organism stands in for a player:
 * each life is observed by the same host counters as a real seat and priced by the server's own
 * earning formula. Run with `pnpm profile:economy [--seconds=1800] [--seed=1701]`.
 */
import {
  botConfig,
  cosmeticCatalog,
  loginRewards,
  missionTemplates,
  progressionRules,
  simulationConfig,
} from '@mutant-io/game-config'
import { publicWorld } from '../../apps/server/src/arena-room.js'
import { BotPopulation } from '../../apps/server/src/bots/population.js'
import { ArenaLife, EventCredits } from '../../apps/server/src/progression/arena-life.js'
import { lifeEarnings } from '../../apps/server/src/progression/earnings.js'
import type { PlayerInput } from '@mutant-io/simulation'

function argument(name: string, fallback: number) {
  const raw = process.argv.find((v) => v.startsWith('--' + name + '='))?.slice(name.length + 3)
  const value = raw === undefined ? fallback : Number(raw)
  if (!Number.isInteger(value) || value <= 0) throw Error('Invalid --' + name)
  return value
}
const seconds = argument('seconds', 1800),
  seed = argument('seed', 1701)
const world = publicWorld(seed),
  population = new BotPopulation(world, botConfig.targetPopulation, 'normal')
const credits = new EventCredits()
const lives = new Map<number, { life: ArenaLife; bornAt: number }>()
const receipts: { seconds: number; coins: number; xp: number; asHumans: number }[] = []
const inputs = new Map<number, PlayerInput>()
const finish = (id: number) => {
  const entry = lives.get(id),
    player = world.players.get(id)
  if (!entry || !player) return
  const r = entry.life.finish(player)
  lives.delete(id)
  if (!r) return
  const base = {
    activeSeconds: r.activeSeconds ?? r.seconds,
    food: r.food,
    humans: r.humans,
    bots: r.bots,
    events: r.events,
    objectives: Math.min(r.events, r.objectives ?? 0),
    species: new Set(r.species).size,
  }
  // Opponents are AI here. `asHumans` prices the same defeats as distinct human opponents.
  const ai = lifeEarnings({ ...base, creditedHumans: 0 })
  const human = lifeEarnings({ ...base, humans: r.bots, bots: 0, creditedHumans: r.bots })
  receipts.push({ seconds: r.seconds, coins: ai.coins, xp: ai.xp, asHumans: human.coins })
}
for (let tick = 0; tick < seconds * simulationConfig.ticksPerSecond; tick++) {
  inputs.clear()
  population.control([], inputs)
  world.step(inputs)
  for (const { player } of population.members.values()) {
    let entry = lives.get(player.id)
    if (entry && entry.bornAt !== player.bornAt) {
      finish(player.id)
      entry = undefined
    }
    if (!player.cells.size) {
      if (entry) finish(player.id)
      continue
    }
    if (!entry) {
      entry = {
        life: new ArenaLife('bot-' + player.id, credits, undefined, 'public', () => new Date()),
        bornAt: player.bornAt,
      }
      lives.set(player.id, entry)
    }
    entry.life.observe(world, player, () => 'bot')
  }
}
for (const id of [...lives.keys()]) finish(id)

const sorted = <T>(list: T[], key: (v: T) => number) => list.map(key).sort((a, b) => a - b)
const median = (values: number[]) => values[Math.floor(values.length / 2)] ?? 0
const played = receipts.reduce((s, r) => s + r.seconds, 0) / 3600
const perHour = receipts.reduce((s, r) => s + r.coins, 0) / Math.max(played, 1e-9)
const perHourHumans = receipts.reduce((s, r) => s + r.asHumans, 0) / Math.max(played, 1e-9)
const cap = progressionRules.dailyGameplayCoins
const dailyEasy = missionTemplates.filter((m) => m.kind === 'daily' && m.difficulty === 'easy')
const missionDay = Math.round(
  (missionTemplates.filter((m) => m.kind === 'daily').reduce((s, m) => s + m.coins, 0) /
    missionTemplates.filter((m) => m.kind === 'daily').length) *
    4,
)
const login = Math.round(loginRewards.reduce((a, b) => a + b, 0) / loginRewards.length)
const prices = (rarity: string) =>
  cosmeticCatalog
    .filter(
      (c) => !c.source && (c.currency ?? 'coins') === 'coins' && c.rarity === rarity && c.price > 0,
    )
    .map((c) => c.price)
const hours = (coins: number, rate: number) => Number((coins / rate).toFixed(2))
const effort = Object.fromEntries(
  ['Common', 'Rare', 'Epic', 'Legendary'].map((rarity) => {
    const list = prices(rarity)
    const typical = median([...list].sort((a, b) => a - b))
    const daily = Math.min(cap, perHour * 0.5) + missionDay + login
    return [
      rarity,
      {
        prices: [Math.min(...list), Math.max(...list)],
        typical,
        playHoursAtMeasuredRate: hours(typical, perHour),
        daysAt30MinutesWithMissionsAndLogin: Number((typical / daily).toFixed(1)),
      },
    ]
  }),
)
console.info(
  JSON.stringify(
    {
      seed,
      simulatedSeconds: seconds,
      lives: receipts.length,
      medianLifeSeconds: median(sorted(receipts, (r) => r.seconds)),
      medianLifeCoins: median(sorted(receipts, (r) => r.coins)),
      p90LifeCoins: sorted(receipts, (r) => r.coins)[Math.floor(receipts.length * 0.9)] ?? 0,
      coinsPerPlayHourVsAi: Math.round(perHour),
      coinsPerPlayHourVsHumans: Math.round(perHourHumans),
      dailyGameplayCap: cap,
      hoursToDailyCapVsAi: hours(cap, perHour),
      averageDailyMissionCoins: missionDay,
      newPlayerDailyMissionCoins: Math.round(
        (dailyEasy.reduce((s, m) => s + m.coins, 0) / dailyEasy.length) * 3,
      ),
      averageLoginCoins: login,
      effort,
    },
    null,
    2,
  ),
)
