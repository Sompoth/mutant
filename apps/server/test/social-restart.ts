import { changeBalance } from '../src/progression/ledger.js'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { PostgresProgress } from '../src/progression/postgres.js'
import { connectDatabase, reconcile } from '../src/progression/schema.js'
import { Identities } from '../src/social/auth.js'
import { Friends, PresenceBook } from '../src/social/friends.js'
import { Groups } from '../src/social/groups.js'
import { Profiles } from '../src/social/profiles.js'
const exec = promisify(execFile),
  name = 'mutant-social-qa-' + randomUUID().slice(0, 8),
  password = randomBytes(20).toString('hex')
const docker = (...args: string[]) =>
  exec('docker', args, {
    env: {
      ...process.env,
      POSTGRES_PASSWORD: password,
      DATABASE_URL: 'postgresql://mutant:' + password + '@127.0.0.1:5432/mutant',
    },
    windowsHide: true,
    timeout: 60000,
  })
const inDb = (...args: string[]) => docker('exec', name, ...args)
async function ready() {
  for (let i = 0; i < 50; i++) {
    try {
      await inDb('psql', '-U', 'mutant', '-d', 'mutant', '-Atc', 'select 1')
      return
    } catch {
      await delay(250)
    }
  }
  throw Error('Disposable PostgreSQL did not become ready.')
}
await docker(
  'run',
  '-d',
  '--name',
  name,
  '-e',
  'POSTGRES_USER=mutant',
  '-e',
  'POSTGRES_DB=mutant',
  '-e',
  'POSTGRES_PASSWORD',
  '-p',
  '127.0.0.1::5432',
  '-p',
  '127.0.0.1::2567',
  'postgres:16-alpine',
)
try {
  await ready()
  const publishedPort = async () =>
    (await docker('port', name, '5432/tcp')).stdout.trim().split(':').at(-1)
  let port = await publishedPort()
  const connect = (db: string) =>
    connectDatabase('postgresql://mutant:' + password + '@127.0.0.1:' + port + '/' + db)
  const sql = connect('mutant'),
    repo = new PostgresProgress(sql)
  let link = ''
  const config = {
    origin: 'http://localhost',
    clans: true,
    mail: async (_address: string, _kind: 'verify' | 'reset', url: string) => {
      link = url.split('=').at(-1)!
    },
  }
  const auth = new Identities(sql, config),
    profiles = new Profiles(repo, config)
  let session = '',
    owner = '',
    snapshot = ''
  try {
    let guest: string
    const previousImage = process.env.SOCIAL_QA_PREVIOUS_IMAGE
    if (previousImage) {
      const seed = `import {randomUUID} from 'node:crypto';
        import {PostgresProgress} from './apps/server/dist/progression/postgres.js';
        import {connectDatabase} from './apps/server/dist/progression/schema.js';
        const sql=connectDatabase(),repo=new PostgresProgress(sql,true);
        try {const guest=await repo.session(),owner=await repo.authenticate(guest);
          await repo.record({id:randomUUID(),account:owner,endedAt:new Date(),seconds:310,food:200,humans:2,bots:3,peak:340,rank:1,events:1,species:['titan']});
          await repo.grantCrystals(owner);await repo.buy(owner,'tidal-ink');await repo.equip(owner,'tidal-ink',false);
          await repo.claim(owner,(await repo.profile(owner)).day,'survive');
          console.log(JSON.stringify({guest,profile:await repo.profile(owner)}));
        }finally{await sql.end()}`
      const run = await docker(
        'run',
        '--rm',
        '--pull=never',
        '--network',
        'container:' + name,
        '-e',
        'DATABASE_URL',
        previousImage,
        'node',
        '--input-type=module',
        '-e',
        seed,
      )
      const before = JSON.parse(run.stdout.trim()) as { guest: string; profile: unknown }
      guest = before.guest
      const [v] = await sql`select max(version)::int as v from schema_versions`
      assert.equal(v!.v, 5)
      owner = await repo.authenticate(guest)
      const upgraded = await repo.profile(owner)
      const original = before.profile as typeof upgraded
      for (const key of [
        'xp',
        'level',
        'coins',
        'crystals',
        'owned',
        'equipped',
        'achievements',
        'stats',
        'missions',
      ] as const)
        assert.deepEqual(upgraded[key], original[key])
      const [current] = await sql`select max(version)::int as v from schema_versions`
      console.log('Verified migration of populated release schema 5 to schema ' + current!.v + '.')
    } else {
      guest = await repo.session()
      owner = await repo.authenticate(guest)
      await repo.record({
        id: randomUUID(),
        account: owner,
        endedAt: new Date(),
        seconds: 310,
        food: 200,
        humans: 2,
        bots: 3,
        peak: 340,
        rank: 1,
        events: 1,
        species: ['titan'],
      })
      await sql.begin((tx) =>
        changeBalance(tx, owner, 'crystals', 25, 'migration-fixture', 'original-wallet'),
      )
      await repo.buy(owner, 'tidal-ink')
      await repo.equip(owner, 'tidal-ink', false)
      const done = (await repo.profile(owner)).missions.find((m) => m.state === 'complete')
      if (done) await repo.claimMission(owner, done.key)
    }
    await auth.email('verify', owner, guest, 'fixture@example.test')
    session = (await auth.finish('verify', owner, guest, link, 'isolated fixture password')).cookie
    await profiles.me(owner)
    await profiles.edit(owner, {
      username: 'restoredpilot',
      label: 'Restored Pilot',
      avatar: 'phage',
      visibility: 'friends',
      show_presence: false,
      accept_requests: false,
    })
    const presence = new PresenceBook({ where: () => undefined }),
      groups = new Groups(sql, presence, true),
      contacts = new Friends(sql, presence)
    const colleague = await repo.authenticate(await repo.session())
    await profiles.me(colleague)
    await profiles.edit(colleague, {
      username: 'returningfriend',
      label: 'Returning Friend',
      avatar: 'phage',
      visibility: 'friends',
      accept_requests: true,
      show_presence: false,
    })
    await contacts.action(owner, 'request', 'returningfriend')
    await contacts.action(colleague, 'accept', 'restoredpilot')
    await groups.mutate(owner, 'party', 'create', {})
    await groups.mutate(owner, 'clan', 'create', { name: 'Restored Colony', tag: 'REST' })
    snapshot = JSON.stringify(await repo.profile(owner))
  } finally {
    await sql.end()
  }
  await inDb('pg_dump', '-U', 'mutant', '-d', 'mutant', '-Fc', '-f', '/tmp/stage8.dump')
  await inDb('pg_restore', '--list', '/tmp/stage8.dump')
  await docker('restart', name)
  await ready()
  port = await publishedPort()
  await inDb('createdb', '-U', 'mutant', 'restored')
  await inDb(
    'pg_restore',
    '--exit-on-error',
    '--no-owner',
    '-U',
    'mutant',
    '-d',
    'restored',
    '/tmp/stage8.dump',
  )
  for (const target of ['mutant', 'restored']) {
    const db = connect(target),
      stored = new PostgresProgress(db)
    try {
      assert.equal(await stored.authenticate(session), owner)
      const info = await new Profiles(stored, config).me(owner)
      const presence = new PresenceBook({ where: () => undefined }),
        groups = new Groups(db, presence, true)
      assert.equal(
        (await new Friends(db, presence).list(owner)).friends[0]?.username,
        'returningfriend',
      )
      assert.equal((await groups.list(owner, 'party'))?.members[0]?.role, 'leader')
      assert.equal((await groups.list(owner, 'clan'))?.tag, 'REST')
      assert.equal(info.registered, true)
      assert.equal(info.username, 'restoredpilot')
      const restored = await stored.profile(owner),
        saved = JSON.parse(snapshot)
      assert.deepEqual(restored, {
        ...saved,
        seasons: { ...saved.seasons, serverTime: restored.seasons?.serverTime },
      })
      assert.equal((await reconcile(db)).length, 0)
      const [counts] =
        await db`select (select count(*)::int from schema_versions) migrations,(select count(*)::int from inventory) items,(select count(*)::int from life_receipts) lives,(select count(*)::int from identities) identities`
      console.log(
        JSON.stringify({
          target,
          ...counts,
          identicalProfile: true,
          persistentFriendPartyClan: true,
          ledgerMismatches: 0,
        }),
      )
    } finally {
      await db.end()
    }
  }
  const candidate = process.env.SOCIAL_QA_SERVER_IMAGE
  if (candidate) {
    const app = name + '-game',
      apiPort = (await docker('port', name, '2567/tcp')).stdout.trim().split(':').at(-1)
    const origin = 'http://127.0.0.1:' + apiPort
    await docker(
      'run',
      '--pull=never',
      '-d',
      '--name',
      app,
      '--network',
      'container:' + name,
      '-e',
      'DATABASE_URL',
      candidate,
    )
    try {
      for (const phase of ['start', 'restart']) {
        if (phase === 'restart') await docker('restart', app)
        let ok = false
        for (let i = 0; i < 60; i++) {
          try {
            ok = (await fetch(origin + '/ready')).ok
          } catch {
            ok = false
          }
          if (ok) break
          await delay(300)
        }
        assert.ok(ok, 'Game did not become ready.')
        const headers = {
          'Content-Type': 'application/json',
          'X-Mutant-Request': '1',
          Cookie: 'mutant_guest=' + session,
        }
        const login = await fetch(origin + '/social/auth/login', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            email: 'fixture@example.test',
            password: 'isolated fixture password',
          }),
        })
        assert.equal(login.status, 200)
        const raw = login.headers.get('set-cookie')!.split(';')[0]!
        session = raw.slice(raw.indexOf('=') + 1)
        const data = await (
          await fetch(origin + '/account/profile', { headers: { Cookie: raw } })
        ).json()
        const original = JSON.parse(snapshot)
        for (const key of [
          'coins',
          'crystals',
          'owned',
          'equipped',
          'achievements',
          'xp',
          'stats',
          'missions',
        ])
          assert.deepEqual(data[key], original[key])
        console.log(
          JSON.stringify({
            linuxServer: phase,
            realPasswordLogin: true,
            identicalInventoryAndStats: true,
          }),
        )
      }
    } finally {
      await docker('rm', '-f', '-v', app)
    }
  }
} finally {
  await docker('rm', '-f', '-v', name)
}
