import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { dailyMissions } from '@mutant-io/game-config'
import type { GuestProfile } from '@mutant-io/shared'
import { ArenaPeer } from '../../apps/server/test/peer.js'

/** Restart only containers belonging to the named, loopback-only verification project. */
const release = process.argv.includes('--production-rehearsal')
const compose = release
  ? [
      'compose',
      '-p',
      'mutant-step10-rehearsal',
      '--env-file',
      '.tools/stage10/rehearsal.env',
      '-f',
      'compose.production.yaml',
    ]
  : ['compose', '-p', 'mutant-stage8-check']
function rehearsalOrigin() {
  const address = execFileSync(
    'docker',
    [...compose, 'port', release ? 'edge' : 'client', release ? '443' : '8080'],
    {
      encoding: 'utf8',
    },
  ).trim()
  assert.match(address, /^127\.0\.0\.1:\d+$/)
  return release ? 'https://localhost:' + address.split(':')[1] : 'http://' + address
}
const waitForOperator = process.argv.includes('--wait-for-operator')
const missionOnly = process.argv.includes('--mission-only')
const remote = waitForOperator || missionOnly
const origin = remote ? new URL(process.env.PLAYTEST_BASE_URL!).origin : rehearsalOrigin()
if (remote) assert.equal(new URL(origin).protocol, 'https:')
let cookie = ''
async function request<T>(path: string, data?: Record<string, string>) {
  const response = await fetch(origin + '/arena-net/account/' + path, {
    headers: { cookie, 'Content-Type': 'application/json', 'X-Mutant-Request': '1' },
    ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
  })
  assert.equal(response.status, 200, 'Account operation ' + path + ' returned ' + response.status)
  const issued = response.headers.get('set-cookie')
  if (issued) cookie = issued.split(';')[0]!
  return (await response.json()) as T
}
const profile = () => request<GuestProfile>('profile')
await request('session', {})
assert.equal((await profile()).coins, 0)
const deadline = Date.now() + (missionOnly ? 540000 : 360000)
let verifiedMission = false
while (Date.now() < deadline) {
  const before = await profile()
  if (missionOnly ? verifiedMission : before.coins >= 8) break
  const { ticket } = await request<{ ticket: string }>('ticket', {})
  const guest = await ArenaPeer.join(
    origin.replace(/^http/, 'ws') + '/arena-net',
    'Field verification',
    undefined,
    ticket,
  )
  try {
    while (Date.now() < deadline) {
      const frame = guest.frame
      if (
        frame &&
        (frame.self.diedAt !== null || frame.self.foodEaten >= 160 || frame.self.peakMass >= 250)
      )
        break
      if (frame) {
        const bodies = [...guest.bodies.values()]
        const cell = bodies.find((e) => e.kind === 'cell' && e.owner === frame.self.id)
        if (cell) {
          const nearest = bodies
            .filter((e) => e.kind === 'food')
            .sort(
              (a, b) =>
                Math.hypot(a.x - cell.x, a.y - cell.y) - Math.hypot(b.x - cell.x, b.y - cell.y),
            )[0]
          if (nearest) guest.input({ steering: { mode: 'target', x: nearest.x, y: nearest.y } })
        }
      }
      await delay(100)
    }
  } finally {
    await guest.leave()
  }
  for (let i = 0; i < 40 && (await profile()).stats.lives === before.stats.lives; i++)
    await delay(100)
  let current = await profile()
  for (const mission of dailyMissions) {
    const state = current.missions.find((m) => m.id === mission.id)
    if (!state || state.claimed || state.progress < mission.target) continue
    const claim = { day: current.day, mission: mission.id }
    await request('claim', claim)
    const rewarded = await profile()
    assert.equal(rewarded.coins, current.coins + mission.coins)
    assert.equal(rewarded.xp, current.xp + mission.xp)
    assert.equal(rewarded.missions.find((m) => m.id === mission.id)?.claimed, true)
    await request('claim', claim)
    assert.deepEqual(await profile(), rewarded)
    console.info(
      JSON.stringify({
        verifiedMission: mission.id,
        coins: mission.coins,
        xp: mission.xp,
        duplicatePaid: false,
      }),
    )
    verifiedMission = true
    current = rewarded
  }
}
if (missionOnly) {
  assert.ok(verifiedMission, 'Guest claimed a real mission in the test window')
  process.exit(0)
}
const earned = await profile()
assert.ok(earned.coins >= 8, 'Guest earned the first cosmetic in the test window')
await request('buy', { item: 'tidal-ink' })
await request('equip', { item: 'tidal-ink' })
const before = await profile()
assert.equal(before.coins, earned.coins - 8)
assert.equal(before.equipped.skin, 'tidal-ink')
async function restartLocalServices() {
  const inspectAddress = (id: string) =>
    execFileSync(
      'docker',
      ['inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', id],
      { encoding: 'utf8' },
    ).trim()
  const containers = ['db', 'server'].map((service) => {
    const id = execFileSync('docker', [...compose, 'ps', '-q', service], {
      encoding: 'utf8',
    }).trim()
    assert.match(id, /^[a-f0-9]{12,64}$/)
    return { id, service, address: inspectAddress(id) }
  })
  // Check liveness and readiness separately while the rehearsal database is offline.
  if (release) {
    const db = containers.find((c) => c.service === 'db')!
    execFileSync('docker', ['stop', db.id], { stdio: 'pipe' })
    try {
      for (let i = 0; i < 20; i++) {
        if ((await fetch(origin + '/ready')).status === 503) break
        await delay(500)
      }
      assert.equal((await fetch(origin + '/ready')).status, 503)
      assert.equal((await fetch(origin + '/health')).status, 200)
      assert.equal(
        (await fetch(origin + '/arena-net/account/profile', { headers: { cookie } })).status,
        503,
      )
    } finally {
      execFileSync('docker', ['start', db.id], { stdio: 'pipe' })
    }
  }
  // Reverse restart order by address to exercise Docker DNS.
  const server = containers.find((c) => c.service === 'server')!
  execFileSync('docker', ['stop', ...containers.map((c) => c.id)], { stdio: 'pipe' })
  for (const c of containers.sort((a, b) =>
    b.address.localeCompare(a.address, 'en', { numeric: true }),
  )) {
    execFileSync('docker', ['start', c.id], { stdio: 'pipe' })
  }
  return inspectAddress(server.id) !== server.address
}
let addressChanged: boolean | undefined
if (waitForOperator) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  try {
    await prompt.question(
      'Guest purchased and equipped Tidal Ink. Press Enter after the approved restart is healthy.\n',
    )
  } finally {
    prompt.close()
  }
} else {
  addressChanged = await restartLocalServices()
}
let lastFailure = ''
let recovered: GuestProfile | undefined
for (let i = 0; i < 80; i++) {
  try {
    recovered = await profile()
    break
  } catch (error) {
    lastFailure = error instanceof Error ? error.message : String(error)
    await delay(500)
  }
}
assert.ok(recovered, 'Account route failed to recover through the proxy: ' + lastFailure)
assert.deepEqual(recovered, before)
console.info(
  JSON.stringify({
    verified: 'same guest after PostgreSQL and game-server restart',
    addressChanged,
    ...(release && !waitForOperator
      ? { databaseOutage: { health: 200, ready: 503, account: 503 } }
      : {}),
    food: before.stats.food,
    publicLives: before.stats.lives,
    xp: before.xp,
    earnedCoins: earned.coins,
    balance: before.coins,
    equipped: before.equipped,
  }),
)
