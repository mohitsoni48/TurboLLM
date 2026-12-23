// The built web app in an installed Chrome at phone width. Request interception serves the build and stands in for
// the daemon, so no port is opened. TURBOLLM_WEBDIST names another build.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import puppeteer, { type HTTPRequest } from 'puppeteer-core'
import { visibleBrowsers } from '../test-support/tests/browser-windows'
import { tmpDir } from '../test-support/tmp'

const DIST = process.env.TURBOLLM_WEBDIST ?? fileURLToPath(new URL('../../dist/webdist', import.meta.url))
const ORIGIN = 'http://turbollm.test'
const TYPES: Record<string, string> = {
  '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.json': 'application/json',
}

const run = {
  id: 'r1', task: 'Read the news on a site with a very long name and several words', model: 'Fixture Model',
  state: 'waiting_approval', startedAt: 0, endedAt: null, reason: null, answer: null,
  steps: [{ n: 1, action: 'open_url', target: `https://example.org/${'long-path-segment-'.repeat(12)}`, result: 'done', reason: 'Look' }],
  pending: {
    id: 'q1', kind: 'approval', site: `https://shop.example/${'x'.repeat(200)}`, target: 'Place order', risks: ['name'],
  },
}

const API: Record<string, unknown> = {
  '/api/v1/settings': { experimental: { computer: true } },
  '/api/v1/computer': { offered: true, startAvailable: true, texts: [], browser: { id: 'chrome' }, activeRun: run },
  '/api/v1/computer/runs': { runs: [run] },
  '/api/v1/computer/runs/r1': run,
}

async function serve(request: HTTPRequest): Promise<void> {
  const { origin, pathname } = new URL(request.url())
  if (origin !== ORIGIN) return request.abort()
  if (pathname.startsWith('/api/')) {
    const body = API[pathname]
    return request.respond({ status: body ? 200 : 404, contentType: 'application/json', body: JSON.stringify(body ?? {}) })
  }
  const asked = join(DIST, pathname)
  const file = existsSync(asked) && statSync(asked).isFile() ? asked : join(DIST, 'index.html')
  return request.respond({ status: 200, contentType: TYPES[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) })
}

const skip = existsSync(join(DIST, 'index.html')) ? false : `the web app is not built at ${DIST}`

test('CU-C-030.4 on a narrow screen the tab needs no horizontal scrolling and Stop and Allow are in view', { skip }, async (t) => {
  const browser = await puppeteer.launch({ channel: 'chrome', headless: !visibleBrowsers(), userDataDir: tmpDir('tllm-narrow-') }).catch(() => null)
  if (!browser) return t.skip('Google Chrome is not installed')
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setViewport({ width: 360, height: 740 })
  await page.setRequestInterception(true)
  page.on('request', serve)
  await page.goto(`${ORIGIN}/computer`)
  // The build itself loaded: a failure below is the screen's, not this stand-in's.
  await page.waitForSelector('#root *', { timeout: 15_000 })
  for (const id of ['computer-stop', 'computer-allow']) {
    const control = await page.waitForSelector(`[data-testid="${id}"]`, { timeout: 15_000 })
    assert.ok(await control!.isIntersectingViewport({ threshold: 1 }), `${id} is not fully in view`)
  }
  // Evaluated in the page, so written as text: the daemon is compiled without the DOM types.
  const overflowing = await page.evaluate(`[...document.querySelectorAll('[data-testid^="computer-"]')]
    .filter((n) => n.getBoundingClientRect().right > innerWidth + 1).map((n) => n.getAttribute('data-testid'))`)
  assert.deepEqual(overflowing, [])
  assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'the page scrolls sideways')
})
