// The built web app in an installed Chrome at a chosen size. Request interception serves the build and stands in for
// the daemon, so no port is opened. TURBOLLM_WEBDIST names another build.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import puppeteer, { type HTTPRequest, type Page } from 'puppeteer-core'
import { tmpDir } from '../tmp'
import { visibleBrowsers } from './browser-windows'

const DIST = process.env.TURBOLLM_WEBDIST ?? fileURLToPath(new URL('../../../dist/webdist', import.meta.url))
const ORIGIN = 'http://turbollm.test'
const TYPES: Record<string, string> = {
  '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.json': 'application/json',
}

/** The `skip` of a test that needs the built app. */
export const appNotBuilt: string | false = existsSync(join(DIST, 'index.html')) ? false : `the web app is not built at ${DIST}`

export const WIDE = { width: 1280, height: 800 }
export const NARROW = { width: 360, height: 740 }

function serve(api: Record<string, unknown>, request: HTTPRequest): Promise<void> {
  const { origin, pathname } = new URL(request.url())
  if (origin !== ORIGIN) return request.abort()
  if (pathname.startsWith('/api/')) {
    const body = api[pathname]
    return request.respond({ status: body ? 200 : 404, contentType: 'application/json', body: JSON.stringify(body ?? {}) })
  }
  const asked = join(DIST, pathname)
  const file = existsSync(asked) && statSync(asked).isFile() ? asked : join(DIST, 'index.html')
  return request.respond({ status: 200, contentType: TYPES[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) })
}

/** The Computer screen over these daemon answers, or null (test skipped) where Chrome is not installed. */
export async function openComputerScreen(
  t: TestContext, viewport: { width: number; height: number }, api: Record<string, unknown>,
): Promise<Page | null> {
  const browser = await puppeteer.launch({ channel: 'chrome', headless: !visibleBrowsers(), userDataDir: tmpDir('tllm-app-') }).catch(() => null)
  if (!browser) {
    t.skip('Google Chrome is not installed')
    return null
  }
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setViewport(viewport)
  await page.setRequestInterception(true)
  page.on('request', (request) => void serve(api, request))
  await page.goto(`${ORIGIN}/computer`)
  // The build itself loaded: a failure after this is the screen's, not this stand-in's.
  await page.waitForSelector('#root *', { timeout: 15_000 })
  return page
}
