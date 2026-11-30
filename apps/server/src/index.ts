import { fileURLToPath } from 'node:url'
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
const { multiplayer } = createGameServer({
  handleSignals: true,
  arena: readArenaOptions(
    process.env,
    process.argv.includes('--load-env') || process.env.NODE_ENV === 'development',
  ),
})
try {
  await multiplayer.listen(port, host)
  const address = host.includes(':') ? `[${host}]` : host
  console.info(`MUTANT.IO server listening at http://${address}:${port}${HEALTH_PATH}`)
} catch (error) {
  await multiplayer.gracefullyShutdown(false)
  throw error
}
