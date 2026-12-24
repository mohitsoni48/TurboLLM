// The media-generation/chat browser checks (contract:mgch-details-shape, flow:mgch-details-failure,
// measure:mgch-result-frame, measure:mgch-reply-spacing, flow:mgch-markdown-image-sources): Chrome against the web UI on
// a Vite dev server whose daemon routes reach a real test daemon with model-script and test-backend (mgch-stack.ts).
// Only files named mgch-*.e2e.ts run here. Chrome resolves only loopback and `example.com` (mapped to the local https
// fixture server), so no check can reach a real host. Run
//   cd turbollm/web && TURBOLLM_CORE_PATH=<core> npx playwright test --config e2e/mgch/test/playwright.mgch.config.ts
import { defineConfig } from '@playwright/test'
import { MGCH_HTTPS_FIXTURE_PORT, MGCH_MAPPED_HOST, MGCH_WEB_PORT } from './mgch-ports'

const ONLY_LOOPBACK_AND_FIXTURE = `MAP ${MGCH_MAPPED_HOST} 127.0.0.1:${MGCH_HTTPS_FIXTURE_PORT}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost`

export default defineConfig({
  testDir: '.',
  testMatch: /mgch-.*\.e2e\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  reporter: 'list',
  globalSetup: './mgch-stack.ts',
  use: {
    baseURL: `http://127.0.0.1:${MGCH_WEB_PORT}`,
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    locale: 'en-US',
    ignoreHTTPSErrors: true,
    trace: 'off',
    launchOptions: { args: [`--host-resolver-rules=${ONLY_LOOPBACK_AND_FIXTURE}`, '--ignore-certificate-errors'] },
  },
})
