import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, test, type Browser, type Page } from '@playwright/test'
import {
  dayMs,
  genesisSeason,
  rankedDefaults,
  rankedSeasonRewards,
  seasonalEventTemplates,
} from '@mutant-io/game-config'
import { createGameServer } from '../../apps/server/src/server.js'
import type { LifeReceipt } from '../../apps/server/src/progression/contracts.js'
import { scheduleSeason, seasonAt } from '../../apps/server/src/progression/season-calendar.js'
import { scheduleSeasonalEvent } from '../../apps/server/src/progression/seasonal-events.js'
import { settleEndedSeasons } from '../../apps/server/src/ranked/season-rewards.js'
import { Friends, PresenceBook } from '../../apps/server/src/social/friends.js'
import { Groups } from '../../apps/server/src/social/groups.js'
import { Profiles } from '../../apps/server/src/social/profiles.js'
import { testDatabase } from '../../apps/server/test/database.js'
import { openArenaSite } from './arena-site.js'

/**
 * Stage 10 release tour. Every Stage 10 screen is reached through the ordinary interface by a
 * registered player whose data was produced by the server's own paths, at three layouts.
 * Set TOUR_SCREENSHOTS to keep the captures.
 */
const layouts = [
  { name: 'desktop', viewport: { width: 1440, height: 900 }, isMobile: false },
  { name: 'tablet', viewport: { width: 820, height: 1180 }, isMobile: true },
  { name: 'mobile', viewport: { width: 390, height: 844 }, isMobile: true },
] as const

test('every Stage 10 feature is reachable from the interface on desktop, tablet and mobile', async ({
  browser,
}, info) => {
  test.skip(info.project.name !== 'desktop', 'The tour opens its own three layouts.')
  test.setTimeout(300_000)
  // Season one began 60 days ago. The tour runs two hours into season two, after settlement.
  let clock = new Date(Date.parse(new Date().toISOString().slice(0, 10)) - 60 * dayMs)
  const db = await testDatabase(() => clock)
  const first = (await seasonAt(db.sql, clock))!
  const second = {
    ...genesisSeason(new Date(first.endsAt), 'second-culture'),
    name: 'Second Culture',
  }
  await scheduleSeason(db.sql, second)

  const presence = new PresenceBook({ where: () => undefined })
  const profiles = new Profiles(db.repo, { origin: 'http://localhost', clans: true })
  const friends = new Friends(db.sql, presence)
  const groups = new Groups(db.sql, presence, true)
  const player = async (name: string, registered: boolean) => {
    const secret = await db.repo.session()
    const id = await db.repo.authenticate(secret)
    await profiles.me(id)
    await profiles.edit(id, {
      username: name,
      label: name[0]!.toUpperCase() + name.slice(1),
      avatar: 'phage',
      visibility: 'public',
      show_presence: true,
      accept_requests: true,
    })
    if (registered)
      await db.sql`insert into identities(account,email,password_hash) values(${id},${name + '@example.test'},'fixture')`
    return { id, secret }
  }
  const me = await player('tourpilot', true),
    ally = await player('mossally', true)
  const rivals = await Promise.all(
    ['rival1', 'rival2', 'rival3', 'rival4', 'rival5'].map((n) => player(n, false)),
  )
  await friends.action(ally.id, 'request', 'tourpilot')
  await friends.action(me.id, 'accept', 'mossally')
  const party = await groups.mutate(me.id, 'party', 'create', {})
  await groups.mutate(me.id, 'party', 'invite', { username: 'mossally' })
  await groups.mutate(ally.id, 'party', 'accept', { group: party })
  const clan = await groups.mutate(me.id, 'clan', 'create', { name: 'Tidal Watch', tag: 'TIDE' })
  await groups.mutate(ally.id, 'clan', 'apply', { group: clan })
  await groups.mutate(me.id, 'clan', 'approve', { username: 'mossally' })

  const life = (at: Date, patch: Partial<LifeReceipt> = {}): LifeReceipt => ({
    id: randomUUID(),
    account: me.id,
    mode: 'public',
    endedAt: at,
    seconds: 420,
    activeSeconds: 420,
    food: 300,
    humans: 2,
    bots: 3,
    peak: 640,
    rank: 1,
    events: 2,
    species: ['titan', 'predator'],
    ...patch,
  })
  // Season one: lives and twelve rated wins against five opponents, archived at 1450.
  for (let d = 1; d <= 6; d++)
    await db.repo.record(life(new Date(Date.parse(first.startsAt) + d * dayMs)))
  for (let i = 0; i < 12; i++) {
    const at = new Date(Date.parse(first.startsAt) + (10 + i) * 3_600_000)
    const id = randomUUID(),
      rival = rivals[i % 5]!.id
    await db.sql`insert into ranked_matches(id,mode,season,region,host,a,b,phase,rules,deadline)
      values(${id},'ranked-duel',${first.id},'local',${randomUUID()},${me.id},${rival},'completed','{}',${at})`
    await db.sql`insert into competitive_history(match_id,account,mode,season,reason,before_rating,after_rating,from_tier,to_tier,k,at)
      values(${id},${me.id},'ranked-duel',${first.id},'win',${1000 + i * 37},${1037 + i * 37},'Silver','Gold',20,${at})`
  }
  await db.sql`insert into competitive_ratings(account,mode,season,rating,wins) values(${me.id},'ranked-duel',${first.id},1450,12)`
  clock = new Date(
    Date.parse(first.endsAt) + (rankedSeasonRewards.settleAfterMinutes + 120) * 60_000,
  )
  const paid = await settleEndedSeasons(db.sql, rankedDefaults, clock)
  // Season two: today's play, a purchase and an equipped design.
  for (let h = 3; h >= 1; h--) await db.repo.record(life(new Date(clock.getTime() - h * 1_800_000)))
  const [design] = await db.sql<
    { id: string }[]
  >`select id from cosmetic_catalog where currency='coins' and price<=(select coins from profiles where id=${me.id}) order by price desc limit 1`
  if (design) {
    await db.repo.buy(me.id, design.id)
    await db.repo.equip(me.id, design.id, false)
  }
  const eventDay = new Date(Date.parse(clock.toISOString().slice(0, 10)))
  for (const e of seasonalEventTemplates(eventDay))
    await scheduleSeasonalEvent(db.sql, { ...e, id: e.id + '-second' })
  // Sessions last 30 days. The seeded one dates from season one, so renew it at the tour clock.
  await db.sql`update guest_sessions set authenticated_at=${clock}, expires_at=${new Date(clock.getTime() + 30 * dayMs)} where account=${me.id}`

  const game = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: { populationTarget: 0, rankedDuelEnabled: true },
    socialConfig: { origin: 'http://localhost', clans: true },
  })
  const failures: string[] = []
  const dir = process.env.TOUR_SCREENSHOTS
  if (dir) await mkdir(resolve(dir), { recursive: true })
  let site: Awaited<ReturnType<typeof openArenaSite>> | undefined
  try {
    await game.multiplayer.listen(0, '127.0.0.1')
    const addr = game.httpServer.address()
    if (!addr || typeof addr === 'string') throw Error('Missing tour listener')
    site = await openArenaSite('http://127.0.0.1:' + addr.port, process.env.LOBBY_RELEASE_DIR)
    info.annotations.push({ type: 'ranked rewards settled', description: String(paid) })
    for (const layout of layouts)
      await tour(
        browser,
        site.origin,
        me.secret,
        layout,
        async (page, name) => {
          const file = `${layout.name}-${name}.png`
          await page.screenshot({ path: dir ? resolve(dir, file) : info.outputPath(file) })
        },
        failures,
      )
  } finally {
    await site?.site.close()
    await game.multiplayer.gracefullyShutdown(false)
    await db.close()
  }
  expect(failures, failures.join('\n')).toEqual([])
})

async function tour(
  browser: Browser,
  origin: string,
  secret: string,
  layout: (typeof layouts)[number],
  shot: (page: Page, name: string) => Promise<void>,
  failures: string[],
) {
  const context = await browser.newContext({
    viewport: layout.viewport,
    isMobile: layout.isMobile,
    hasTouch: layout.isMobile,
    deviceScaleFactor: layout.isMobile ? 2 : 1,
  })
  await context.addCookies([{ name: 'mutant_guest', value: secret, url: origin }])
  const page = await context.newPage()
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run()
      await shot(page, name)
    } catch (e) {
      failures.push(`${layout.name} ${name}: ${(e as Error).message.split('\n')[0]}`)
      await shot(page, name + '-FAILED').catch(() => {})
    }
    // Leave every dialog before the next step.
    for (let i = 0; i < 3; i++) {
      const close = page.getByRole('button', { name: 'Close dialog' })
      if (
        await close
          .first()
          .isVisible()
          .catch(() => false)
      )
        await close.first().click()
      else break
    }
  }
  const hub = (label: string) =>
    page.getByRole('navigation', { name: 'Player hub' }).getByRole('button', { name: label })
  const dialog = (name: string) => page.getByRole('dialog', { name })
  try {
    await page.goto(origin)
    await step('01-lobby', async () => {
      await expect(page.getByLabel('Currency balances')).not.toContainText('—')
      await expect(page.getByRole('button', { name: 'Ranked Duel', exact: true })).toBeVisible()
    })
    await step('02-ranked-duel', async () => {
      await page.getByRole('button', { name: 'Ranked Duel', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Find Ranked Match' })).toBeVisible()
    })
    await page.goto(origin)
    await step('03-profile', async () => {
      await hub('Player profile').click()
      await expect(page.getByText('@tourpilot')).toBeVisible()
    })
    await step('04-season-progression', async () => {
      await page.getByRole('button', { name: 'View season progression' }).click()
      await expect(dialog('Seasons')).toContainText('Second Culture')
      await expect(dialog('Seasons')).toContainText(/Level \d+/)
    })
    await step('05-season-archive-ranked-reward', async () => {
      await page.getByRole('button', { name: 'View season progression' }).click()
      await dialog('Seasons').getByRole('button', { name: 'View season archive' }).click()
      await expect(dialog('Seasons')).toContainText('Genesis')
      const archive = dialog('Seasons').getByRole('region', { name: 'Season archive' })
      const reward = archive.getByText(/Season reward · .* coins/)
      await reward.scrollIntoViewIfNeeded()
      await expect(reward).toContainText('12 qualifying matches against 5 opponents')
    })
    await step('06-battle-pass', async () => {
      await hub('Battle Pass').click()
      await expect(dialog('Battle Pass')).toContainText(/Tier \d+/)
    })
    for (const [tab, region, file] of [
      ['Daily', 'Today', '07-missions-daily'],
      ['Weekly', 'Weekly challenges', '08-missions-weekly'],
      ['Login rewards', 'Login rewards', '09-login-rewards'],
      ['Achievements', 'Achievements', '10-achievements'],
    ] as const)
      await step(file, async () => {
        await hub('Missions').click()
        await dialog('Missions').getByRole('button', { name: tab, exact: true }).click()
        await expect(
          dialog('Missions').getByRole('region', { name: region, exact: true }),
        ).toBeVisible()
      })
    await step('11-shop', async () => {
      await hub('Shop').click()
      await expect(dialog('Shop')).toBeVisible()
      await expect(
        dialog('Shop').getByRole('region', { name: 'Featured', exact: true }),
      ).toBeVisible()
    })
    await step('12-inventory', async () => {
      await hub('Collection').click()
      await expect(dialog('Collection')).toContainText(/Equipped|Owned/i)
    })
    await step('13-featured-events', async () => {
      await page.getByRole('button', { name: 'Featured events' }).first().click()
      await expect(
        dialog('Featured events').getByRole('region', { name: 'Active events' }),
      ).toBeVisible()
    })
    await step('14-friends', async () => {
      await hub('Friends').click()
      await expect(page.getByText('mossally').first()).toBeVisible()
    })
    await step('15-party', async () => {
      await hub('Party management').click()
      await expect(page.getByText('mossally').first()).toBeVisible()
    })
    await step('16-clans', async () => {
      await hub('Clans').click()
      await expect(page.getByText('Tidal Watch').first()).toBeVisible()
    })
    await step('17-leaderboards', async () => {
      await hub('Leaderboards').click()
      await page.getByRole('button', { name: 'Ranked ladder' }).click()
      await expect(
        page.getByRole('button', { name: 'Leaderboard', exact: true }).first(),
      ).toBeVisible()
    })
  } finally {
    await context.close()
  }
}
