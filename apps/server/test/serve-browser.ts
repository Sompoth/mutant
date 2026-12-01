import type { FullConfig } from '@playwright/test'
import { readArenaOptions } from '../src/config.js'
import { createGameServer } from '../src/server.js'
import { testDatabase } from './database.js'

export default async function serveBrowserTests(config: FullConfig) {
  const url = new URL(String(config.metadata.arenaEndpoint))
  const db = await testDatabase()
  const { multiplayer } = createGameServer({
    handleSignals: false,
    progression: db.service,
    arena: readArenaOptions(process.env, true),
  })
  try {
    await multiplayer.listen(Number(url.port), url.hostname)
  } catch (error) {
    await db.close()
    throw error
  }
  // Let the test runner close both services, including on Windows where killing a child skips its shutdown hooks.
  return async () => {
    try {
      await multiplayer.gracefullyShutdown(false)
    } finally {
      await db.close()
    }
  }
}
