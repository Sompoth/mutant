import assert from 'node:assert/strict'
import { rankedDefaults } from '@mutant-io/game-config'
import { RankedQueue } from '../../apps/server/src/ranked/queue.js'
import { testDatabase } from '../../apps/server/test/database.js'
import {
  queuePlayer,
  rankedPlayer,
  type RankedPlayer,
} from '../../apps/server/test/ranked-fixture.js'

// Measure the database dispatcher separately from HTTP and the arena simulation.
const db = await testDatabase(undefined, rankedDefaults)
let roomSlots = 0
const queue = new RankedQueue(
  db.repo.rankings,
  'local-workload',
  () => false,
  undefined,
  () => roomSlots,
)
try {
  const depth = queue.rules.queueCapacity
  const players: RankedPlayer[] = []
  while (players.length <= depth) {
    const batch = Math.min(8, depth + 1 - players.length)
    players.push(...(await Promise.all(Array.from({ length: batch }, () => rankedPlayer(db)))))
  }
  const start = performance.now()
  const admissions = await Promise.all(
    players.slice(0, depth).map(async (player) => {
      const sent = performance.now()
      const result = await queuePlayer(queue, player)
      assert.equal(result.phase, 'waiting')
      return performance.now() - sent
    }),
  )
  const queuedMs = performance.now() - start
  await assert.rejects(queuePlayer(queue, players[depth]!), /queue is full/)
  roomSlots = 8
  const enabled = performance.now()
  for (let i = 0; i < roomSlots; i++) await queue.dispatch()
  const dispatchMs = performance.now() - enabled
  const [checks, seats] = await Promise.all([
    db.sql`select count(*)::int n from ranked_matches where phase='ready'`,
    db.sql`select count(*) filter(where match_id is not null)::int ready,
      count(*) filter(where match_id is null)::int waiting from ranked_queue`,
  ])
  assert.equal(checks[0]!.n, roomSlots)
  assert.equal(seats[0]!.ready, 2 * roomSlots)
  assert.equal(seats[0]!.waiting, depth - 2 * roomSlots)
  admissions.sort((a, b) => a - b)
  console.info(
    JSON.stringify({
      concurrentEntries: depth,
      admitted: seats[0]!.ready + seats[0]!.waiting,
      queueBatchMs: Math.round(queuedMs),
      admissionP95Ms: Math.round(admissions[Math.ceil(0.95 * depth) - 1]!),
      proposals: checks[0]!.n,
      proposalBatchMs: Math.round(dispatchMs),
      stillWaiting: seats[0]!.waiting,
    }),
  )
} finally {
  try {
    await queue.close()
  } finally {
    await db.close()
  }
}
