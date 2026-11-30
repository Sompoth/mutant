import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    // Colyseus's process monitor also uses fork IPC. Worker threads keep its
    // messages separate from Vitest's test-runner protocol.
    pool: 'threads',
    include: ['apps/**/*.test.ts', 'packages/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    restoreMocks: true,
  },
})
