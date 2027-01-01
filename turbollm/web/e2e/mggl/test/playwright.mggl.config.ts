// The media-generation/gallery layout checks (checks.md, Harness: layout matrix, layout reads, contained-picture
// goldens): Chrome against the web UI on a Vite dev server whose daemon routes reach a real media daemon with the
// gallery module and the real thumbnail maker (mggl-stack.ts). The layout matrix cells (1440 x 900, 820 x 1180,
// 390 x 844, light and dark) are walked inside each check, as each method lists its own cells. One device pixel per
// CSS pixel, animations off. Only files named mggl-*.e2e.ts run here. Run
//   cd turbollm/web && npx playwright test --config e2e/mggl/test/playwright.mggl.config.ts
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'
import { MGGL_WEB_PORT } from './mggl-web-port'

export default defineConfig({
  testDir: '.',
  testMatch: /mggl-.*\.e2e\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  outputDir: join(tmpdir(), 'turbollm-mggl-results'),
  globalSetup: './mggl-stack.ts',
  use: {
    baseURL: `http://127.0.0.1:${MGGL_WEB_PORT}`,
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    actionTimeout: 15_000,
    trace: 'off',
  },
})
