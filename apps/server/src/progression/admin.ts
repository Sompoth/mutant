import { readFile, writeFile } from 'node:fs/promises'
import { initialSeason, scheduleSeason } from './season-calendar.js'
import { fileURLToPath } from 'node:url'
import { SeasonalRatings } from '../ranked/ratings.js'
import { reviewReports } from '../social/moderation.js'
import {
  connectDatabase,
  migrate,
  reconcile,
  reconcileMissionRewards,
  reconcilePassClaims,
  reconcileSeasonXp,
} from './schema.js'
import { adjustBalance, reconcilePurchases, refundPurchase, scheduleCollection } from './shop.js'
import { reconcileClanLogos } from '../social/clan-identity.js'
import { randomUUID } from 'node:crypto'
import { seasonalEventTemplates } from '@mutant-io/game-config'
import { reconcileSeasonalClaims, scheduleSeasonalEvent } from './seasonal-events.js'
import { reconcileRankedRewards, settleEndedSeasons } from '../ranked/season-rewards.js'
import { readRankedSettings } from '../ranked/config.js'

try {
  process.loadEnvFile(fileURLToPath(new URL('../../../../.env', import.meta.url)))
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
}
const sql = connectDatabase()
try {
  if (process.argv[2] !== 'season-template' && process.argv[2] !== 'events-template')
    await migrate(sql)
  if (process.argv[2] === 'season-template') {
    const [, , , file, start, id] = process.argv
    if (!file || !start || !id) throw Error('Supply an output filename, UTC start and season ID.')
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(start))
      throw Error('Season start must be a UTC timestamp ending in Z, such as 2027-02-01T00:00:00Z.')
    const definition = initialSeason(new Date(), id, start, '')
    try {
      await writeFile(file, JSON.stringify(definition, null, 2) + '\n', { flag: 'wx' })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
        throw Error(file + ' already exists. Choose a new filename to keep the existing draft.')
      throw error
    }
    console.info('Wrote season template ' + file)
  } else if (process.argv[2] === 'season-schedule') {
    if (!process.argv[3]) throw Error('Supply a season definition JSON file.')
    const definition = JSON.parse(await readFile(process.argv[3], 'utf8'))
    await scheduleSeason(sql, definition, new Date())
    console.info('Scheduled season ' + definition.id)
  } else if (process.argv[2] === 'events-template') {
    const [, , , file, start] = process.argv
    if (!file || !start || !/^\d{4}-\d\d-\d\dT00:00:00Z$/.test(start))
      throw Error(
        'Supply an output filename and a UTC midnight start, such as 2027-03-01T00:00:00Z.',
      )
    const drafts = seasonalEventTemplates(new Date(start))
    try {
      await writeFile(file, JSON.stringify(drafts, null, 2) + '\n', { flag: 'wx' })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
        throw Error(file + ' already exists. Choose a new filename to keep the existing draft.')
      throw error
    }
    console.info('Wrote ' + drafts.length + ' event drafts to ' + file)
  } else if (process.argv[2] === 'events-schedule') {
    if (!process.argv[3]) throw Error('Supply an event definition JSON file.')
    const parsed: unknown = JSON.parse(await readFile(process.argv[3], 'utf8'))
    const list = Array.isArray(parsed) ? parsed : [parsed]
    // All or nothing: one invalid or clashing definition schedules none of the file.
    const added = await sql.begin(async (tx) => {
      const ids: string[] = []
      for (const e of list) if (await scheduleSeasonalEvent(tx, e)) ids.push(e.id)
      return ids
    })
    console.info(added.length ? 'Scheduled ' + added.join(', ') : 'Already scheduled.')
  } else if (process.argv[2] === 'ranked-settle') {
    const paid = await settleEndedSeasons(sql, readRankedSettings(), new Date())
    console.info('Settled ' + paid + ' ranked season rewards.')
  } else if (process.argv[2] === 'analytics-cohort') {
    // Moves an account between real players and internal test traffic in every report.
    const [account, cohort] = process.argv.slice(3)
    if (!/^[0-9a-f-]{36}$/.test(account ?? '') || (cohort !== 'player' && cohort !== 'internal'))
      throw Error('Usage: analytics-cohort ACCOUNT_UUID player|internal')
    const rows =
      await sql`update profiles set analytics_cohort=${cohort} where id=${account!} returning id`
    console.info(rows.length ? 'Account cohort set to ' + cohort + '.' : 'No such account.')
  } else if (process.argv[2] === 'ranked-void')
    console.info(
      (await new SeasonalRatings(sql).invalidate(
        process.argv[3] ?? '',
        process.argv.slice(4).join(' '),
      ))
        ? 'Ranked match invalidated.'
        : 'Already invalidated.',
    )
  else if (process.argv[2] === 'reports')
    console.info(
      JSON.stringify(await reviewReports(sql, process.argv[3] ?? 'list', process.argv[4])),
    )
  else if (process.argv[2] === 'shop-schedule') {
    if (!process.argv[3]) throw Error('Supply a storefront collection JSON file.')
    const collection = JSON.parse(await readFile(process.argv[3], 'utf8'))
    await scheduleCollection(sql, collection)
    console.info('Scheduled collection ' + collection.id)
  } else if (process.argv[2] === 'refund') {
    const [, , , purchase, ...reason] = process.argv
    if (!purchase || !reason.length) throw Error('Supply a purchase ID and a reason.')
    const done = await refundPurchase(sql, { purchase, reason: reason.join(' '), at: new Date() })
    console.info(done ? 'Purchase refunded.' : 'Already refunded.')
  } else if (process.argv[2] === 'adjust') {
    const [, , , account, currency, amount, ...reason] = process.argv
    if (!account || (currency !== 'coins' && currency !== 'crystals') || !reason.length)
      throw Error('Supply an account, coins or crystals, a whole amount and a reason.')
    const source = randomUUID()
    await adjustBalance(sql, {
      source,
      account,
      currency,
      amount: Number(amount),
      reason: reason.join(' '),
      at: new Date(),
    })
    console.info('Recorded adjustment ' + source)
  } else if (process.argv[2] === 'reconcile') {
    const [differences, seasons, passes, rewards, purchases, events, ranked, clanLogos] =
      await Promise.all([
        reconcile(sql),
        reconcileSeasonXp(sql),
        reconcilePassClaims(sql),
        reconcileMissionRewards(sql),
        reconcilePurchases(sql),
        reconcileSeasonalClaims(sql),
        reconcileRankedRewards(sql),
        reconcileClanLogos(sql),
      ])
    const mismatches =
      differences.length +
      seasons.length +
      passes.length +
      rewards.length +
      purchases.length +
      events.length +
      ranked.length +
      clanLogos.length
    console.info(
      JSON.stringify({
        mismatches,
        accounts: differences,
        seasons,
        passes,
        rewards,
        purchases,
        events,
        ranked,
        clanLogos,
      }),
    )
    if (mismatches) process.exitCode = 1
  } else console.info('Progression schema is current.')
} catch (error) {
  // Operator mistakes and validation failures print one line instead of a stack trace.
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  await sql.end()
}
