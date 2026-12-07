/**
 * Upgrades a schema seeded by an older release and proves that every row and column that existed
 * before is unchanged. New columns and tables are ignored. Rows a migration adds are reported.
 *
 * Usage: tsx tests/deployment/migration-preservation.ts <snapshot.json>
 * The snapshot names its schema and holds every table's rows from the older release.
 */
import { readFile } from 'node:fs/promises'
import { connectDatabase, localDatabase } from '../../apps/server/src/progression/schema.js'
import { PostgresProgress } from '../../apps/server/src/progression/postgres.js'
import { reconcile } from '../../apps/server/src/progression/schema.js'

type Snapshot = {
  schema: string
  version: number
  snapshot: Record<string, { columns: string[]; rows: Record<string, unknown>[] }>
}
const file = process.argv[2]
if (!file) throw Error('Usage: migration-preservation.ts <snapshot.json>')
const before = JSON.parse(await readFile(file, 'utf8')) as Snapshot
const url = process.env.TEST_DATABASE_URL || localDatabase
const sql = connectDatabase(url, before.schema)
const report: Record<string, unknown> = { schema: before.schema, from: before.version }
try {
  const repo = new PostgresProgress(sql)
  const started = performance.now()
  await repo.ready()
  report.migrationMs = Math.round(performance.now() - started)
  await repo.analytics.close()
  const [v] = await sql<{ v: number }[]>`select max(version) v from schema_versions`
  report.to = v!.v
  const changed: Record<string, unknown> = {}
  const added: Record<string, number> = {}
  for (const [table, { columns, rows }] of Object.entries(before.snapshot)) {
    const list = columns.map((c) => `"${c}"`).join(',')
    const order = columns.map((c) => `"${c}"::text`).join(',')
    const after = JSON.parse(
      JSON.stringify(await sql.unsafe(`select ${list} from "${table}" order by ${order}`)),
    ) as Record<string, unknown>[]
    const key = (r: Record<string, unknown>) => JSON.stringify(columns.map((c) => r[c]))
    const now = new Set(after.map(key))
    const missing = rows.filter((r) => !now.has(key(r)))
    if (missing.length) changed[table] = { missingOrAltered: missing.length, sample: missing[0] }
    if (after.length > rows.length) added[table] = after.length - rows.length
  }
  report.tables = Object.keys(before.snapshot).length
  report.rows = Object.values(before.snapshot).reduce((n, t) => n + t.rows.length, 0)
  report.unchanged = Object.keys(changed).length === 0
  report.changed = changed
  report.rowsAddedByMigrations = added
  // The ledger must still equal every balance after the upgrade.
  report.ledger = await reconcile(sql)
} finally {
  await sql.end()
}
console.log(JSON.stringify(report, null, 2))
if (!report.unchanged) process.exitCode = 1
