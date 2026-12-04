import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { PostgresProgress } from './progression/postgres.js'
import { connectDatabase } from './progression/schema.js'
import { ProgressionService } from './progression/service.js'
import { Operations } from './operations.js'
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
const operations = new Operations(sql, () => repository.ready())
progression.outbox.onRetry = () => {
  if (++operations.counts.receiptRetries === 1 || operations.counts.receiptRetries % 20 === 0)
    operations.log('receipt_retry', { attempts: operations.counts.receiptRetries })
}
void repository.ready().catch(() => operations.log('storage_unavailable'))
const { multiplayer, ranked } = createGameServer({
  handleSignals: true,
  operations,
  progression,
  arena: readArenaOptions(
    process.env,
    process.argv.includes('--load-env') || process.env.NODE_ENV === 'development',
  ),
})
multiplayer.onShutdown(async () => {
  operations.log('shutdown')
  await progression.outbox.close()
  try {
    await ranked?.close()
  } finally {
    await sql.end()
  }
})
try {
  await multiplayer.listen(port, host)
  operations.log('listening', { port })
} catch (error) {
  await multiplayer.gracefullyShutdown(false)
  throw error
}
