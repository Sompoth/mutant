import { fileURLToPath } from 'node:url'
import { SeasonalRatings } from '../ranked/ratings.js'
import { reviewReports } from '../social/moderation.js'
import { connectDatabase, migrate, reconcile } from './schema.js'

try {
  process.loadEnvFile(fileURLToPath(new URL('../../../../.env', import.meta.url)))
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
}
const sql = connectDatabase()
try {
  await migrate(sql)
  if (process.argv[2] === 'ranked-void')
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
  else if (process.argv[2] === 'reconcile') {
    const differences = await reconcile(sql)
    console.info(JSON.stringify({ mismatches: differences.length, accounts: differences }))
    if (differences.length) process.exitCode = 1
  } else console.info('Progression schema is current.')
} finally {
  await sql.end()
}
