// The media-store-integrity browser checks (characterisation and integrity): Chrome against the web UI on a Vite dev
// server whose daemon routes reach an in-process media daemon with test-backend (msti-stack.ts). Only files named
// msti-*.e2e.ts run here, so the web UI's own Playwright config (testDir ./e2e, *.spec.ts) never collects them. Run
//   cd turbollm/web && TURBOLLM_CORE_PATH=<core> npx playwright test --config e2e/msti/test/playwright.msti.config.ts
import { defineConfig } from '@playwright/test'
import { MSTI_WEB_PORT } from './msti-web-port'

export default defineConfig({
  testDir: '.',
  testMatch: /msti-.*\.e2e\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: 'list',
  globalSetup: './msti-stack.ts',
  use: {
    baseURL: `http://127.0.0.1:${MSTI_WEB_PORT}`,
    channel: 'chrome',
    viewport: { width: 1280, height: 800 },
    trace: 'off',
  },
})
