import { defineConfig } from '@playwright/test'

// Dedicated ports allow the suite to run alongside a developer's live session.
const host = '127.0.0.1'
const serverPort = '12567'
const clientPort = '15173'
const serverURL = `http://${host}:${serverPort}`
const clientURL = `http://${host}:${clientPort}`

export default defineConfig({
  testDir: './tests/browser',
  globalSetup: './apps/server/test/serve-browser.ts',
  metadata: { arenaEndpoint: serverURL },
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
        // Keep DOM traces and failure screenshots. Continuous canvas filmstrips stall touch teardown.
        trace: { mode: 'retain-on-failure', screenshots: false },
      },
    },
    ...(process.env.SOCIAL_WEBKIT === 'true'
      ? [
          {
            name: 'social-webkit',
            testMatch: '**/social.spec.ts',
            use: {
              browserName: 'webkit' as const,
              viewport: { width: 390, height: 844 },
              isMobile: true,
              hasTouch: true,
              deviceScaleFactor: 2,
            },
          },
        ]
      : []),
  ],
  webServer: {
    command: 'pnpm --filter @mutant-io/client dev',
    env: { CLIENT_HOST: host, CLIENT_PORT: clientPort, CLIENT_PROXY_TARGET: serverURL },
    url: clientURL,
    timeout: 60_000,
  },
})
