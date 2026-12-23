import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { type Download, expect, type Page, test as base } from '@playwright/test'
import { dlsfString } from '../../../src/api/test/test-support/dlsf-spec'
import type { DaemonVariant, LaunchedDaemon } from './test/launch-contract'
import { type BrowserPlace, expectedRunLog, type ForwardedRequest, isPageScriptRequest, launchDaemon, RunLogObserver, serveWebApp, signInWithKey } from './test/run-log-world'

// flow:dlsf-run-log-save and flow:dlsf-run-log-remote (downloads-safety DLSF-C-030.1, .2, .6, DLSF-W-001.1, .2; plan
// sections 3.9 and 5.7): the auto-tune results dialog's Save with "Download run log" chosen, in a real Chrome, against
// a real daemon behind the Vite-served web app. Driven by the test IDs of validation/test-ids.json. On the baseline
// build the page fetches the run log with its key and saves it through an object URL (web/src/lib/api.ts
// downloadWithAuth), so DLSF-W-001.1 and DLSF-W-001.2 fail there; the results dialog has no test IDs yet either.

const RUN_LOG_READ = '/api/v1/bench/log'
const RUN_LOG_ADDRESS = '/api/v1/bench/log/address'
const TRANSFER_PREFIX = '/api/v1/media-transfer/'
const NO_DOWNLOAD_WINDOW_MS = 3000

interface RunLogPage {
  daemon: LaunchedDaemon
  /** The origin the page loads the web app from. */
  appOrigin: string
  /** Every API request the web app's proxy has forwarded to the daemon, page script's and the browser's own. */
  forwarded: readonly ForwardedRequest[]
  page: Page
  observer: RunLogObserver
}

type OpenRunLogPage = (variant: DaemonVariant, place: BrowserPlace) => Promise<RunLogPage>

const test = base.extend<{ openRunLogPage: OpenRunLogPage }>({
  openRunLogPage: async ({ browser }, use) => {
    const teardown: Array<() => Promise<void>> = []
    await use(async (variant, place) => {
      const launched = await launchDaemon(variant)
      teardown.push(launched.stop)
      const app = await serveWebApp(launched.daemon, place)
      teardown.push(app.close)
      const context = await browser.newContext({ baseURL: app.origin, acceptDownloads: true })
      teardown.push(() => context.close())
      if (place === 'remote-device') await signInWithKey(context, launched.daemon.remoteKey)
      const page = await context.newPage()
      const observer = await RunLogObserver.attach(page)
      return { daemon: launched.daemon, appOrigin: app.origin, forwarded: app.forwarded, page, observer }
    })
    for (const step of teardown.reverse()) await step()
  },
})

/** Opens the tuned model's detail dialog on the Models screen and saves the finished auto-tune with the run log chosen. */
async function saveTunedSettingsWithRunLog(page: Page): Promise<void> {
  await page.goto('/models')
  // test-ids.json names no hook for the model row's "Load settings" button that opens the detail dialog.
  await page.getByRole('button', { name: 'Load settings' }).first().click()
  await expect(page.getByTestId('models.detail.dialog')).toBeVisible()
  await expect(page.getByTestId('models.tune_result.dialog')).toBeVisible()
  await expect(page.getByTestId('models.tune_result.download_log')).toBeChecked()
  await page.getByTestId('models.tune_result.save').click()
}

test('DLSF-C-030.1 the saved run log has the name and the bytes the run log read answers', async ({ openRunLogPage }) => {
  const { daemon, page } = await openRunLogPage('finished', 'this-computer')
  const expected = await expectedRunLog(daemon)

  const saved = await saveAndDownload(page)

  expect(saved.suggestedFilename()).toBe(expected.name)
  expect(await readDownload(saved)).toEqual(expected.bytes)
})

// Chrome fetches a download in the browser process, which the page's request events and DevTools session never report
// (DLSF-SF-14): the page side shows what page script requested, the proxy in front of the daemon shows the browser's
// own fetch of the address.
test('DLSF-W-001.1 the page script requests the run log address once and never fetches the address; the browser fetches it as a download', async ({ openRunLogPage }) => {
  const { daemon, page, observer, forwarded } = await openRunLogPage('finished', 'this-computer')
  const expected = await expectedRunLog(daemon)

  const saved = await saveAndDownload(page)

  const addressRequests = observer.requestsTo(RUN_LOG_ADDRESS)
  expect(addressRequests.map((r) => ({ method: r.method, byPageScript: isPageScriptRequest(r) })), 'one run log address request, made by page script').toEqual([{ method: 'POST', byPageScript: true }])
  expect(forwarded.filter((r) => r.path === RUN_LOG_ADDRESS).map((r) => r.method), 'the daemon is asked for one run log address').toEqual(['POST'])
  expect(observer.requestsTo(RUN_LOG_READ).filter(isPageScriptRequest), 'the page script never reads the run log itself').toEqual([])
  expect(forwarded.filter((r) => r.path === RUN_LOG_READ), 'nothing reads the run log through the read route').toEqual([])
  expect(observer.requestsUnder(TRANSFER_PREFIX).filter(isPageScriptRequest), 'the page script never fetches the address').toEqual([])
  const savedPath = new URL(saved.url()).pathname
  expect(savedPath.startsWith(TRANSFER_PREFIX), 'the download is of a transfer address').toBe(true)
  const transfers = forwarded.filter((r) => r.path.startsWith(TRANSFER_PREFIX))
  expect(transfers, 'the browser fetches the address once, as a download, without the key').toEqual([{ method: 'GET', path: savedPath, fetchMode: 'navigate', carriesKey: false }])
  expect(saved.suggestedFilename()).toBe(expected.name)
})

test('DLSF-W-001.2 the page creates no object URL for the run log', async ({ openRunLogPage }) => {
  const { page, observer } = await openRunLogPage('finished', 'this-computer')

  await saveAndDownload(page)

  expect(observer.downloads).toHaveLength(1)
  expect(await observer.objectUrlsCreated()).toBe(0)
})

test('DLSF-C-030.2 with no run log, saving tuned settings with the log chosen shows string:dlsf.error.no_bench_log and saves no file', async ({ openRunLogPage }) => {
  const { page, observer } = await openRunLogPage('held-result', 'this-computer')

  await saveTunedSettingsWithRunLog(page)

  await expect(page.getByTestId('app.toast').filter({ hasText: dlsfString('dlsf.error.no_bench_log') })).toBeVisible()
  await expect(page.waitForEvent('download', { timeout: NO_DOWNLOAD_WINDOW_MS })).rejects.toThrow(/Timeout/)
  expect(observer.downloads).toHaveLength(0)
})

test('DLSF-C-030.6 a remote browser with an API key saves the run log on its own device', async ({ openRunLogPage }) => {
  const { daemon, appOrigin, page, observer } = await openRunLogPage('finished', 'remote-device')
  const expected = await expectedRunLog(daemon)
  expect((await fetch(`${appOrigin}${RUN_LOG_READ}`)).status, 'control: the daemon judges the remote device as a LAN caller that needs its key').toBe(401)

  const saved = await saveAndDownload(page)

  expect(saved.suggestedFilename()).toBe(expected.name)
  expect(await readDownload(saved)).toEqual(expected.bytes)
  expect(filesNamed(daemon.dataDir, expected.name), "the daemon's computer gains no such file").toEqual([])
  expect([...observer.requestsTo(RUN_LOG_READ), ...observer.requestsUnder(TRANSFER_PREFIX)].filter(isPageScriptRequest), 'the remote page script never fetches the run log').toEqual([])
})

async function saveAndDownload(page: Page): Promise<Download> {
  const [saved] = await Promise.all([page.waitForEvent('download'), saveTunedSettingsWithRunLog(page)])
  return saved
}

async function readDownload(download: Download): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of await download.createReadStream()) chunks.push(Buffer.from(chunk as Uint8Array))
  return Buffer.concat(chunks)
}

function filesNamed(folder: string, name: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === name)
    .map((entry) => join(entry.parentPath, entry.name))
}
