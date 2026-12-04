import type { RankedSettings } from '@mutant-io/game-config'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectDatabase, localDatabase } from '../src/progression/schema.js'
import { PostgresProgress } from '../src/progression/postgres.js'
import { ProgressionService } from '../src/progression/service.js'

/** Isolate each integration suite in a newly created schema, including its catalog and ledger. */
export async function testDatabase(now?: () => Date, rankedSettings?: RankedSettings) {
  const url = process.env.TEST_DATABASE_URL || localDatabase
  const schema = 'test_' + randomUUID().replaceAll('-', '')
  const admin = connectDatabase(url)
  await admin`create schema ${admin(schema)}`
  const sql = connectDatabase(url, schema)
  const repo = new PostgresProgress(sql, true, now, rankedSettings)
  const directory = await mkdtemp(join(tmpdir(), 'mutant-receipts-'))
  const service = new ProgressionService(repo, directory, false)
  await repo.ready()
  return {
    repo,
    sql,
    service,
    directory,
    async close() {
      await service.outbox.close()
      await sql.end()
      await admin`drop schema ${admin(schema)} cascade`
      await admin.end()
      await rm(directory, { recursive: true, force: true })
    },
  }
}
