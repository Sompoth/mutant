import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  earnedDesigns,
  membershipDesigns,
  dayMs,
  genesisPassTrack,
  genesisSeason,
  premiumPassProduct,
  type PassTier,
  type SeasonDefinition,
} from '@mutant-io/game-config'
import type { BattlePassView, PassClaimSummary } from '@mutant-io/shared'
import { dropShopSchema, testDatabase } from './database.js'
import { scheduleSeason, seasonAt } from '../src/progression/season-calendar.js'
import { awardXp } from '../src/progression/season-progress.js'
import { grantPremiumPass, revokeEntitlement } from '../src/progression/entitlements.js'
import { reconcile, reconcilePassClaims, reconcileSeasonXp } from '../src/progression/schema.js'
import { PostgresProgress } from '../src/progression/postgres.js'
import { ProgressionService } from '../src/progression/service.js'
import { readDevelopmentGrants } from '../src/config.js'
import type { LifeReceipt } from '../src/progression/contracts.js'

const start = Date.parse('2026-03-01T00:00:00Z')
async function fixture() {
  let now = new Date(start + 12 * 3600_000)
  const clock = () => now
  const db = await testDatabase(clock)
  const genesis = (await seasonAt(db.sql, now))!
  const set = (at: Date | string | number) => {
    now = new Date(at)
  }
  const guest = async () => db.repo.authenticate(await db.repo.session())
  /** Seasonal XP through the server journal, as a claimed mission or completed life would add it. */
  const earn = (account: string, season: SeasonDefinition, xp: number) =>
    db.sql.begin((tx) => awardXp(tx, account, season, 'test-xp', randomUUID(), clock(), xp))
  return { db, clock, set, genesis, guest, earn }
}
const states = (view: BattlePassView, tier: number) => {
  const t = view.tiers[tier - 1]!
  return [t.free.state, t.premium.state]
}
const total = (all: PassClaimSummary[]) =>
  all.reduce(
    (a, b) => ({
      claimed: a.claimed + b.claimed,
      coins: a.coins + b.coins,
      crystals: a.crystals + b.crystals,
      items: [...a.items, ...b.items],
      converted: [...a.converted, ...b.converted],
    }),
    { claimed: 0, coins: 0, crystals: 0, items: [] as string[], converted: [] as string[] },
  )

it('defines fifty tiers with XP and rewards on both tracks and keeps premium designs cosmetic', () => {
  const track = genesisSeason(new Date(start)).rules.battlePass.track!
  expect(track).toHaveLength(50)
  expect(track.map((t) => t.tier)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1))
  expect(track[0]!.xp).toBe(100)
  expect(track[49]!.xp).toBe(29_500)
  expect(track.every((t, i) => !i || t.xp > track[i - 1]!.xp)).toBe(true)
  const kinds = new Set(track.flatMap((t) => [t.free.kind, t.premium.kind]))
  expect([...kinds].sort()).toEqual(['coins', 'cosmetic', 'crystals'])
  const designs = track.flatMap((t) =>
    [t.free, t.premium].flatMap((r) => (r.kind === 'cosmetic' ? [r.item] : [])),
  )
  expect(new Set(designs).size).toBe(designs.length)
  expect(genesisPassTrack({ first: 100, increment: 20 })).toEqual(track)
})

it('unlocks tiers from server XP, claims free rewards once under concurrency and unlocks reached premium tiers after a later grant', async () => {
  const { db, clock, genesis, guest, earn } = await fixture()
  try {
    const owner = await guest()
    let view = await db.repo.battlePass(owner, null)
    expect(view).toMatchObject({
      tier: 0,
      xp: 0,
      maxTier: 50,
      premium: false,
      premiumOffered: true,
      claimable: 0,
      claimOpen: true,
      next: 100,
    })
    expect(states(view, 1)).toEqual(['locked', 'locked'])
    const life: LifeReceipt = {
      id: randomUUID(),
      account: owner,
      mode: 'public',
      endedAt: clock(),
      startedAtMs: clock().getTime() - 300_000,
      seconds: 300,
      activeSeconds: 300,
      food: 300,
      humans: 0,
      bots: 0,
      rank: 1,
      peak: 300,
      events: 1,
      objectives: 1,
      species: ['titan'],
    }
    await db.repo.record(life)
    const earned = (await db.repo.battlePass(owner, null)).xp
    expect(earned).toBeGreaterThan(0)
    await earn(owner, genesis, 520 - earned)
    view = await db.repo.battlePass(owner, null)
    expect(view).toMatchObject({ tier: 4, xp: 520, floor: 520, next: 700, claimable: 4 })
    for (const tier of [1, 2, 3, 4])
      expect(states(view, tier)).toEqual(['eligible', 'premium-required'])
    expect(states(view, 5)).toEqual(['locked', 'locked'])
    await expect(db.repo.claimPass(owner, genesis.id, 5, 'free')).rejects.toThrow(/Reach this tier/)
    await expect(db.repo.claimPass(owner, genesis.id, 1, 'premium')).rejects.toThrow(/premium/)

    const coinsBefore = (await db.repo.profile(owner)).coins
    const results = await Promise.all([
      ...Array.from({ length: 8 }, () => db.repo.claimPass(owner, genesis.id, 1, 'free')),
      db.repo.claimPass(owner, genesis.id, null, null),
      db.repo.claimPass(owner, genesis.id, null, null),
    ])
    expect(total(results)).toEqual({
      claimed: 4,
      coins: 45,
      crystals: 0,
      items: ['genesis-spark'],
      converted: [],
    })
    // A repeated claim after commit changes nothing.
    expect(await db.repo.claimPass(owner, genesis.id, 2, 'free')).toMatchObject({ claimed: 0 })
    let profile = await db.repo.profile(owner)
    expect(profile.coins).toBe(coinsBefore + 45)
    expect(profile.owned).toContain('genesis-spark')
    expect(profile.catalog.map((c) => c.id)).toContain('genesis-spark')
    expect(profile.catalog.map((c) => c.id)).not.toContain('pioneer-sigil')
    await expect(db.repo.buy(owner, 'pioneer-sigil')).rejects.toThrow(/unavailable/)
    await db.repo.equip(owner, 'genesis-spark', false)
    expect(await db.sql`select * from pass_claims where account=${owner}`).toHaveLength(4)

    const purchase = randomUUID()
    const fulfillment = {
      source: purchase,
      account: owner,
      season: genesis.id,
      at: clock(),
      reason: 'stage 11 checkout',
    }
    expect(
      await Promise.all([
        grantPremiumPass(db.sql, fulfillment),
        grantPremiumPass(db.sql, fulfillment),
      ]),
    ).toContain(true)
    expect(await grantPremiumPass(db.sql, fulfillment)).toBe(false)
    expect(await db.sql`select product from entitlement_grants where account=${owner}`).toEqual([
      { product: premiumPassProduct(genesis.id) },
    ])
    view = await db.repo.battlePass(owner, null)
    expect(view).toMatchObject({ premium: true, claimable: 4 })
    for (const tier of [1, 2, 3, 4]) expect(states(view, tier)).toEqual(['claimed', 'eligible'])
    const premium = await Promise.all([
      db.repo.claimPass(owner, genesis.id, null, null),
      db.repo.claimPass(owner, genesis.id, 4, 'premium'),
    ])
    expect(total(premium)).toEqual({
      claimed: 4,
      coins: 50,
      crystals: 0,
      items: ['pioneer-sigil', 'orbit-salute'],
      converted: [],
    })
    const pass =
      await db.sql`select tier,track,entitlement from pass_claims where account=${owner} and track='premium' order by tier`
    expect(pass.every((r) => r.entitlement === purchase)).toBe(true)

    // Persisted claims and progress survive a server restart.
    const restarted = new PostgresProgress(db.sql, clock)
    expect(await restarted.battlePass(owner, null)).toEqual(await db.repo.battlePass(owner, null))
    await earn(owner, genesis, 700 - 520)
    view = await restarted.battlePass(owner, null)
    expect(view.tier).toBe(5)
    expect(states(view, 5)).toEqual(['eligible', 'eligible'])
    expect(view.tiers[4]!.free.reward).toEqual({ kind: 'cosmetic', item: 'field-wave' })

    // A revoked grant stops later premium claims. Earlier claims remain.
    expect(
      await revokeEntitlement(db.sql, { source: purchase, at: clock(), reason: 'refund test' }),
    ).toBe(true)
    view = await db.repo.battlePass(owner, null)
    expect(view.premium).toBe(false)
    expect(states(view, 5)).toEqual(['eligible', 'premium-required'])
    expect(states(view, 4)).toEqual(['claimed', 'claimed'])
    await expect(db.repo.claimPass(owner, genesis.id, 5, 'premium')).rejects.toThrow(/premium/)
    profile = await db.repo.profile(owner)
    expect(profile.owned).toEqual(expect.arrayContaining(['pioneer-sigil', 'orbit-salute']))
    await expect(db.sql`delete from pass_claims`).rejects.toThrow(/append only/)
    await expect(db.sql`delete from entitlement_revocations`).rejects.toThrow(/append only/)
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcileSeasonXp(db.sql)).toEqual([])
    expect(await reconcilePassClaims(db.sql)).toEqual([])
  } finally {
    await db.close()
  }
})

it('applies the duplicate policy, honors the grace period, expires unclaimed rewards and archives the pass', async () => {
  const { db, set, genesis, guest, earn } = await fixture()
  try {
    const owner = await guest()
    const rerun: PassTier[] = [
      {
        tier: 1,
        xp: 50,
        free: { kind: 'cosmetic', item: 'genesis-spark' },
        premium: { kind: 'cosmetic', item: 'tidal-ink' },
      },
      {
        tier: 2,
        xp: 100,
        free: { kind: 'coins', amount: 5 },
        premium: { kind: 'crystals', amount: 3 },
      },
      {
        tier: 3,
        xp: 150,
        free: { kind: 'cosmetic', item: 'field-wave' },
        premium: { kind: 'coins', amount: 9 },
      },
    ]
    const second = genesisSeason(new Date(genesis.endsAt), 'season-2')
    second.rules.battlePass = {
      ...second.rules.battlePass,
      tiers: 3,
      track: rerun,
      duplicate: { mode: 'coins', coins: { Common: 7, Rare: 11, Epic: 13, Legendary: 17 } },
    }
    await scheduleSeason(db.sql, second)
    const third = genesisSeason(new Date(second.endsAt), 'season-3')
    third.rules.battlePass = {
      ...third.rules.battlePass,
      tiers: 1,
      track: [rerun[0]!],
      duplicate: { mode: 'none' },
    }
    await scheduleSeason(db.sql, third)
    const invalid = genesisSeason(new Date(third.endsAt), 'invalid')
    await expect(
      scheduleSeason(db.sql, {
        ...invalid,
        rules: {
          ...invalid.rules,
          battlePass: {
            ...invalid.rules.battlePass,
            tiers: 2,
            track: [rerun[0]!, { ...rerun[0]!, tier: 2, xp: 60 }],
          },
        },
      }),
    ).rejects.toThrow(/Invalid/)

    await earn(owner, genesis, 360)
    await db.repo.claimPass(owner, genesis.id, 1, 'free')
    await db.repo.claimPass(owner, genesis.id, 2, 'free')
    await db.repo.buy(owner, 'tidal-ink')

    // Season two is running and Genesis is in its claim grace period.
    set(Date.parse(genesis.endsAt) + 3600_000)
    expect((await db.repo.battlePass(owner, null)).season.id).toBe(second.id)
    let old = await db.repo.battlePass(owner, genesis.id)
    expect(old).toMatchObject({ claimOpen: true, premiumOffered: false })
    expect(old.season.status).toBe('completed')
    expect(old.seasons.map((s) => s.id)).toEqual([second.id, genesis.id])
    expect(states(old, 3)).toEqual(['eligible', 'premium-required'])
    await expect(
      grantPremiumPass(db.sql, {
        source: randomUUID(),
        account: owner,
        season: genesis.id,
        at: new Date(Date.parse(genesis.endsAt) + 3600_000),
        reason: 'late purchase',
      }),
    ).rejects.toThrow(/announced or running/)
    expect(await db.repo.claimPass(owner, genesis.id, 3, 'free')).toMatchObject({ claimed: 1 })

    await earn(owner, second, 150)
    let view = await db.repo.battlePass(owner, null)
    expect(view.tiers[0]!.free).toMatchObject({ state: 'eligible', duplicate: { coins: 7 } })
    expect(view.tiers[0]!.premium).toMatchObject({
      state: 'premium-required',
      duplicate: { coins: 7 },
    })
    await db.repo.grantDevelopmentPass(owner, second.id)
    expect(await db.repo.claimPass(owner, second.id, null, null)).toEqual({
      claimed: 6,
      coins: 7 + 7 + 5 + 9,
      crystals: 3,
      items: ['field-wave'],
      converted: ['genesis-spark', 'tidal-ink'],
    })
    view = await db.repo.battlePass(owner, null)
    expect(view.tiers[0]!.free).toMatchObject({ state: 'claimed', outcome: 'converted' })
    expect(view.tiers[2]!.free).toMatchObject({ state: 'claimed', outcome: 'granted' })
    expect(view.claimable).toBe(0)

    // Earned Genesis rewards that were not claimed during the grace period expire.
    set(genesis.claimUntil)
    old = await db.repo.battlePass(owner, genesis.id)
    expect(old.season.status).toBe('archived')
    expect(old.claimOpen).toBe(false)
    expect(states(old, 1)).toEqual(['claimed', 'expired'])
    expect(states(old, 50)).toEqual(['expired', 'expired'])
    await expect(db.repo.claimPass(owner, genesis.id, 1, 'premium')).rejects.toThrow(/ended/)
    expect(await db.repo.claimPass(owner, genesis.id, null, null)).toMatchObject({ claimed: 0 })
    expect((await db.repo.battlePass(owner, null)).seasons).toEqual([
      { id: second.id, name: second.name, status: 'active' },
      { id: genesis.id, name: genesis.name, status: 'archived' },
    ])
    expect((await db.repo.seasonHistory(owner, null)).rows[0]).toMatchObject({
      season: { id: genesis.id, status: 'archived' },
      passXp: 360,
      passTier: 3,
      passClaims: 3,
      premium: false,
    })
    expect((await db.repo.profile(owner)).owned).toEqual(
      expect.arrayContaining(['genesis-spark', 'tidal-ink', 'field-wave']),
    )

    // A season that records duplicates without a substitute.
    set(third.startsAt)
    await earn(owner, third, 50)
    expect(await db.repo.claimPass(owner, third.id, 1, 'free')).toEqual({
      claimed: 1,
      coins: 0,
      crystals: 0,
      items: [],
      converted: ['genesis-spark'],
    })
    expect((await db.repo.battlePass(owner, third.id)).tiers[0]!.free.outcome).toBe('recorded')
    expect(await reconcile(db.sql)).toEqual([])
    expect(await reconcilePassClaims(db.sql)).toEqual([])
    expect(await reconcileSeasonXp(db.sql)).toEqual([])
    expect(Date.parse(third.claimUntil) - Date.parse(third.endsAt)).toBe(14 * dayMs)
  } finally {
    await db.close()
  }
})

it('authenticates every pass request, validates claims and keeps development grants out of ordinary and production servers', async () => {
  const { db, genesis, earn } = await fixture()
  const directory = await mkdtemp(join(tmpdir(), 'mutant-pass-'))
  const developer = new ProgressionService(db.repo, directory, false, { developmentGrants: true })
  const servers = [db.service, developer].map((service) =>
    createServer((req, res) => void service.handle(req, res)),
  )
  try {
    const [ordinary, development] = (await Promise.all(
      servers.map(
        (http) =>
          new Promise<string>((resolve) =>
            http.listen(0, '127.0.0.1', () => {
              const address = http.address()
              if (!address || typeof address === 'string') throw Error('Missing endpoint')
              resolve('http://127.0.0.1:' + address.port + '/account/')
            }),
          ),
      ),
    )) as [string, string]
    const post = (base: string, path: string, data: Record<string, unknown>, cookie = '') =>
      fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mutant-Request': '1', cookie },
        body: JSON.stringify(data),
      })
    const secret = await db.repo.session(),
      owner = await db.repo.authenticate(secret),
      cookie = 'mutant_guest=' + secret
    const rivalSecret = await db.repo.session(),
      rival = 'mutant_guest=' + rivalSecret
    await earn(owner, genesis, 100)

    expect((await fetch(ordinary + 'battle-pass')).status).toBe(401)
    const claim = { season: genesis.id, tier: '1', track: 'free' }
    expect((await post(ordinary, 'pass-claim', claim)).status).toBe(401)
    expect(
      (await post(ordinary, 'pass-claim', claim, 'mutant_guest=' + 'f'.repeat(64))).status,
    ).toBe(401)
    const read = await fetch(ordinary + 'battle-pass', { headers: { cookie } })
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ tier: 1, developmentGrants: false })
    expect(
      (await fetch(ordinary + 'battle-pass?season=..%2F', { headers: { cookie } })).status,
    ).toBe(400)
    expect(
      (await fetch(ordinary + 'battle-pass?season=nowhere', { headers: { cookie } })).status,
    ).toBe(404)

    for (const bad of [
      { ...claim, track: 'gold' },
      { ...claim, tier: '0' },
      { ...claim, tier: 1 },
      { ...claim, tier: '99' },
      { ...claim, xp: '99999' },
      { season: genesis.id, tier: '1' },
    ])
      expect((await post(ordinary, 'pass-claim', bad, cookie)).status).toBe(400)
    expect((await post(ordinary, 'pass-claim', { ...claim, tier: '2' }, cookie)).status).toBe(409)
    expect(
      (await post(ordinary, 'pass-claim', { ...claim, track: 'premium' }, cookie)).status,
    ).toBe(409)
    for (const forged of ['set-xp', 'pass-tier', 'dev/premium-pass'])
      expect(
        (await post(ordinary, forged, { season: genesis.id, xp: '30000' }, cookie)).status,
      ).toBe(404)
    expect((await post(ordinary, 'dev/premium-pass', { season: genesis.id }, cookie)).status).toBe(
      404,
    )
    expect(await db.sql`select * from entitlement_grants`).toEqual([])

    // A rival's session claims only for the rival.
    const other = await post(ordinary, 'pass-claim-all', { season: genesis.id }, rival)
    expect(await other.json()).toMatchObject({ summary: { claimed: 0 }, pass: { tier: 0 } })
    const mine = await post(ordinary, 'pass-claim', claim, cookie)
    const result = (await mine.json()) as { pass: BattlePassView; summary: PassClaimSummary }
    expect(result.summary).toMatchObject({ claimed: 1, items: ['genesis-spark'] })
    expect(result.pass.claimable).toBe(0)
    expect(result.pass.tiers[0]!.free).toMatchObject({ state: 'claimed', outcome: 'granted' })
    expect((await post(ordinary, 'pass-claim', claim, cookie)).status).toBe(200)
    expect(await db.sql`select account from pass_claims`).toEqual([{ account: owner }])

    const granted = await post(development, 'dev/premium-pass', { season: genesis.id }, cookie)
    expect(await granted.json()).toMatchObject({
      premium: true,
      developmentGrants: true,
      claimable: 1,
    })
    expect(
      (await fetch(development + 'profile', { headers: { cookie } }).then((r) => r.json()))
        .developmentGrants,
    ).toBe(true)

    expect(readDevelopmentGrants({})).toBe(false)
    expect(readDevelopmentGrants({ BATTLE_PASS_DEV_GRANTS: 'true' })).toBe(true)
    expect(() => readDevelopmentGrants({ BATTLE_PASS_DEV_GRANTS: 'yes' })).toThrow(/true or false/)
    expect(() =>
      readDevelopmentGrants({ BATTLE_PASS_DEV_GRANTS: 'true', NODE_ENV: 'production' }),
    ).toThrow(/production/)
    vi.stubEnv('NODE_ENV', 'production')
    expect(
      () => new ProgressionService(db.repo, directory, true, { developmentGrants: true }),
    ).toThrow(/production/)
  } finally {
    vi.unstubAllEnvs()
    for (const http of servers)
      if (http.listening) await new Promise<void>((r) => http.close(() => r()))
    await developer.outbox.close()
    await rm(directory, { recursive: true, force: true })
    await db.close()
  }
})

it(
  'upgrades a populated version 12 schema once and gives a pre-10.3 season definition the generated track',
  { timeout: 20_000 },
  async () => {
    const { db, set, genesis, guest, earn } = await fixture()
    try {
      const owner = await guest()
      await earn(owner, genesis, 300)
      await db.repo.claimSeason(owner, genesis.id, 'milestone/first-culture')
      const before = await db.repo.profile(owner)
      const legacy = genesisSeason(new Date(genesis.endsAt), 'legacy-season')
      delete legacy.rules.battlePass.track
      await scheduleSeason(db.sql, legacy)
      // This test owns an isolated schema. These are exactly the additions made by migration 13.
      await dropShopSchema(db.sql)
      await db.sql`drop table pass_claims, entitlement_revocations`
      await db.sql`delete from cosmetic_catalog where currency='pass'`
      await db.sql`alter table cosmetic_catalog drop constraint cosmetic_catalog_currency_check`
      await db.sql`alter table cosmetic_catalog add constraint cosmetic_catalog_currency_check check (currency = 'coins')`
      await db.sql`delete from schema_versions where version=13`
      const repos = [
        new PostgresProgress(db.sql, db.repo.clock),
        new PostgresProgress(db.sql, db.repo.clock),
      ]
      await Promise.all(repos.map((r) => r.ready()))
      expect(await db.sql`select version from schema_versions where version=13`).toHaveLength(1)
      const migrated = await repos[0]!.profile(owner)
      expect(migrated).toMatchObject({
        xp: before.xp,
        coins: before.coins,
        owned: before.owned,
        equipped: before.equipped,
      })
      expect(migrated.catalog.some((c) => c.source)).toBe(false)
      expect(
        await db.sql`select count(*)::int n from cosmetic_catalog where currency='pass'`,
      ).toEqual([{ n: 18 + earnedDesigns.length + membershipDesigns.length }])
      expect((await repos[1]!.battlePass(owner, null)).tier).toBe(2)
      set(legacy.startsAt)
      await earn(owner, legacy, 220)
      const view = await repos[1]!.battlePass(owner, null)
      expect(view).toMatchObject({ season: { id: legacy.id }, tier: 2, maxTier: 50, claimable: 2 })
      expect(view.tiers.map((t) => t.xp)).toEqual(
        genesisPassTrack({ first: 100, increment: 20 }).map((t) => t.xp),
      )
      expect(await repos[0]!.claimPass(owner, legacy.id, null, null)).toMatchObject({
        claimed: 2,
        coins: 15,
        items: ['genesis-spark'],
      })
    } finally {
      await db.close()
    }
  },
)
