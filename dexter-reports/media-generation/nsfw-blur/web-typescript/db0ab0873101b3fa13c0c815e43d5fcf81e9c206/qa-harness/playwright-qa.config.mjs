// QA-only Playwright config (kept outside the repo): Google Chrome channel, own Vite port, never reuse a server.
export default {
  testDir: '/Users/manish/Documents/TurboLLM/turbollm/web/e2e',
  testMatch: 'mgnb-card-blur.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: '/Users/manish/Documents/TurboLLM/dexter-reports/media-generation/nsfw-blur/web-typescript/db0ab0873101b3fa13c0c815e43d5fcf81e9c206/e2e-results.json' }]],
  outputDir: '/private/tmp/claude-501/s/198593537894/scratchpad/qa-nsfw/pw/out',
  use: { baseURL: 'http://localhost:5291', channel: 'chrome', headless: true, trace: 'off' },
  projects: [{ name: 'chrome', use: { channel: 'chrome', viewport: { width: 1280, height: 720 } } }],
  webServer: {
    command: 'npx vite --port 5291 --strictPort',
    cwd: '/Users/manish/Documents/TurboLLM/turbollm/web',
    url: 'http://localhost:5291',
    reuseExistingServer: false,
    timeout: 60000,
  },
}
