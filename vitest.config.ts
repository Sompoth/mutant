import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    // Colyseus's process monitor also uses fork IPC. Worker threads keep its
    // messages separate from Vitest's test-runner protocol.
    pool: 'threads',
    // Socket and receipt timing tests share the CPU with PostgreSQL. Eight workers keep them stable.
    poolOptions: { threads: { maxThreads: 8 } },
    include: ['apps/**/*.test.ts', 'packages/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    restoreMocks: true,
    // Database integration files each migrate an isolated schema. When they run in parallel on
    // one local PostgreSQL, a single case can exceed the 5 second default without being stuck.
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
})
