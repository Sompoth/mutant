import { fileURLToPath } from 'node:url'
import { connectDatabase, migrate, reconcile } from './schema.js'

try {
  process.loadEnvFile(fileURLToPath(new URL('../../../../.env', import.meta.url)))
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
}
const sql = connectDatabase()
try {
  await migrate(sql)
  if (process.argv[2] === 'reconcile') {
    const differences = await reconcile(sql)
    console.info(JSON.stringify({ mismatches: differences.length, accounts: differences }))
    if (differences.length) process.exitCode = 1
  } else console.info('Progression schema is current.')
} finally {
  await sql.end()
}
