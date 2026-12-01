import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { PostgresProgress } from './progression/postgres.js'
import { connectDatabase } from './progression/schema.js'
import { ProgressionService } from './progression/service.js'
import { HEALTH_PATH } from '@mutant-io/shared'
import { readServerConfig, readArenaOptions } from './config.js'
import { createGameServer } from './server.js'

if (process.argv.includes('--load-env')) {
  try {
    process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
}

const { host, port } = readServerConfig(process.env)
const sql = connectDatabase()
const repository = new PostgresProgress(
  sql,
  process.env.NODE_ENV !== 'production' && process.env.DEV_CRYSTAL_GRANTS === 'true',
)
const progression = new ProgressionService(
  repository,
  resolve(process.env.RECEIPT_DIR || '.receipts'),
  process.env.COOKIE_SECURE === 'true',
)
// The arena remains playable if PostgreSQL is restarting. The next account request retries migrations.
void repository.ready().catch(() => console.warn('Progress storage unavailable at startup.'))
const { multiplayer } = createGameServer({
  handleSignals: true,
  progression,
  arena: readArenaOptions(
    process.env,
    process.argv.includes('--load-env') || process.env.NODE_ENV === 'development',
  ),
})
multiplayer.onShutdown(async () => {
  await progression.outbox.close()
  await sql.end()
})
try {
  await multiplayer.listen(port, host)
  const address = host.includes(':') ? `[${host}]` : host
  console.info(`MUTANT.IO server listening at http://${address}:${port}${HEALTH_PATH}`)
} catch (error) {
  await multiplayer.gracefullyShutdown(false)
  throw error
}
