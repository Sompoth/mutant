import { defineConfig } from '@playwright/test'

// Dedicated ports allow the suite to run alongside a developer's live session.
const host = '127.0.0.1'
const serverPort = '12567'
const clientPort = '15173'
const serverURL = `http://${host}:${serverPort}`
const clientURL = `http://${host}:${clientPort}`

export default defineConfig({
  testDir: './tests/browser',
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  workers: 1,
  use: {
    browserName: 'chromium',
    baseURL: clientURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    {
      name: 'mobile',
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @mutant-io/server exec tsx src/index.ts',
      env: { SERVER_HOST: host, SERVER_PORT: serverPort, NODE_ENV: 'development' },
      url: `${serverURL}/health`,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @mutant-io/client dev',
      env: { CLIENT_HOST: host, CLIENT_PORT: clientPort, CLIENT_PROXY_TARGET: serverURL },
      url: clientURL,
      timeout: 60_000,
    },
  ],
})
