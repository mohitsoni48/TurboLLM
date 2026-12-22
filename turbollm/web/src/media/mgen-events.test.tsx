// The browser follows media generation through the daemon only, and catches up at once after a dropped connection
// or a hidden tab (MGEN-W-002, MGEN-W-003), driven through the real App over the fake daemon. The page's status
// surfaces are the observable part the parent owns: the header chip, the status panel and the Settings > ComfyUI
// status block (checks.md flow:mgen-web-tab-catch-up, flow:mgen-remote-browser-parity).
import { act, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAuthToken } from '../lib/api'
import { placePageMarker, type RenderedApp, renderApp, shortenElementErrors } from '../test/mgen-app'
import { COMFYUI_ADDRESS, type Credential, type FakeDaemon, installFakeDaemon, type StorageSummary } from '../test/mgen-fake-daemon'
import { specText } from '../test/mgen-spec-strings'
import {
  block,
  chip,
  findChip,
  IDLE,
  openPanel,
  publish,
  rendering,
  textIn,
  waitForEventStream,
} from '../test/mgen-status-surfaces'

vi.mock('../screens/WorkspaceScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
// The whole app loads its screens' code on first use, which a cold run can take seconds for.
vi.setConfig({ testTimeout: 20_000 })

let daemon: FakeDaemon | undefined
let app: RenderedApp | undefined

afterEach(() => {
  vi.useRealTimers()
  app?.unmount()
  app = undefined
  daemon?.uninstall()
  daemon = undefined
  vi.restoreAllMocks()
  localStorage.clear()
  for (const marker of document.querySelectorAll('[data-page-marker]')) marker.remove()
})

const COMFYUI_SETTINGS = '/settings?section=network'
const RENDERING_LINE = specText('mgen.status.running_job', { stage: specText('mgen.stage.rendering', { step: 12, total: 20 }) })
const IDLE_LINE = specText('mgen.status.idle')
const TWO_IMAGES: StorageSummary = { total: { count: 2, bytes: 2_000_000 }, image: { count: 2, bytes: 2_000_000 }, video: { count: 0, bytes: 0 } }

async function openApp(path: string, credential: Credential = 'owner'): Promise<FakeDaemon> {
  const fake = installFakeDaemon({ credential })
  daemon = fake
  if (credential !== 'owner') setAuthToken(`${credential}-token`)
  app = await renderApp(path)
  await waitForEventStream(fake)
  return fake
}

/** The block shows j1 rendering, the chip is up: the state the tab had before it lost the daemon. */
async function followRender(fake: FakeDaemon): Promise<void> {
  await publish(fake, rendering(12, 20, 42.7, 0))
  await waitFor(() => expect(textIn(block(), 'mgen.status.running_job')).toContain(RENDERING_LINE), { timeout: 3_000 })
  await findChip()
}

/** The block shows the finished render from the snapshot: nothing running, the two new items stored, no chip. */
function expectCaughtUp(where: string): void {
  expect(textIn(block(), 'mgen.status.running_job'), `${where}: running line`).toContain(IDLE_LINE)
  expect(textIn(block(), 'mgen.status.storage'), `${where}: storage line`).toContain(
    specText('mgen.status.storage', { count: 2, size: '\u0000' }).split('\u0000')[0],
  )
  expect(chip(), `${where}: chip`).toBeNull()
}

/** The element of the page that shows a job as done (`mgen.state.done`) together with each of `mediaIds`, as text or
 *  as a `data-media-id`, or null. validation/test-ids.json names no test ID for a finished job, so the page is
 *  searched for the smallest element showing both. */
function finishedJobShown(mediaIds: string[]): Element | null {
  const done = specText('mgen.state.done')
  const references = (element: Element, id: string) =>
    (element.textContent ?? '').includes(id) || element.matches(`[data-media-id="${id}"]`) || element.querySelector(`[data-media-id="${id}"]`) !== null
  const showing = [...document.body.querySelectorAll('*')].filter(
    (element) => (element.textContent ?? '').includes(done) && mediaIds.every((id) => references(element, id)),
  )
  return showing.find((element) => !showing.some((other) => other !== element && element.contains(other))) ?? null
}

/** Records every WebSocket and EventSource the page opens, without opening any. */
function watchSockets(): string[] {
  const opened: string[] = []
  class RecordingSocket extends EventTarget {
    readyState = 0
    constructor(url: string | URL) {
      super()
      opened.push(String(url))
    }
    close(): void {
      this.readyState = 3
    }
    send(): void {
      throw new Error('the recording socket never connects')
    }
  }
  vi.stubGlobal('WebSocket', RecordingSocket)
  vi.stubGlobal('EventSource', RecordingSocket)
  return opened
}

/** Every address the page reached for, by request, socket or an element that loads by itself (an image or video
 *  source), that points at ComfyUI. */
function comfyuiDestinations(fake: FakeDaemon, sockets: string[]): string[] {
  const comfyui = new URL(COMFYUI_ADDRESS)
  const attributes = [...document.querySelectorAll('[src], [srcset], [poster]')].flatMap((node) =>
    ['src', 'srcset', 'poster'].map((name) => node.getAttribute(name) ?? ''),
  )
  return [...fake.requests.map((request) => request.href), ...sockets, ...attributes].filter(
    (address) => address.includes(comfyui.host) || address.includes(comfyui.hostname),
  )
}

describe('a browser tab following media generation', () => {
  it('MGEN-W-002.1 a tab whose connection drops during a render and returns after the job finished shows it finished from the snapshot, without a page reload', async () => {
    const fake = await openApp(COMFYUI_SETTINGS)
    await followRender(fake)
    const marker = placePageMarker()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    await act(async () => {
      fake.dropConnection()
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      fake.finishJob('j1', ['m-1', 'm-2'], { ...IDLE, storage: TWO_IMAGES })
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(textIn(block(), 'mgen.status.running_job'), 'while the connection is down').toContain(RENDERING_LINE)
    await act(async () => {
      fake.restoreConnection()
      // sse.ts reopens a dropped stream after SSE_RETRY_MS (3 s).
      await vi.advanceTimersByTimeAsync(3_000)
      await vi.advanceTimersByTimeAsync(50)
    })
    vi.useRealTimers()

    await waitFor(() => expectCaughtUp('after the connection returned'))
    expect(fake.openStreams()).toBe(1)
    expect(marker.isConnected).toBe(true)

    // Hidden-tab variant: hidden during the render, shown after the end.
    await followRender(fake)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => {
      fake.finishJob('j1', ['m-1', 'm-2'], { ...IDLE, storage: TWO_IMAGES })
    })
    visibility.mockReturnValue('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expectCaughtUp('after the tab showed again'))
    expect(marker.isConnected).toBe(true)
  })

  it('MGEN-W-002.1 after the connection returns, the tab shows the job that finished meanwhile as done with its media item IDs, without a page reload', async () => {
    const fake = await openApp(COMFYUI_SETTINGS)
    await followRender(fake)
    expect(finishedJobShown(['m-1', 'm-2']), 'before the cut').toBeNull()
    const marker = placePageMarker()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    await act(async () => {
      fake.dropConnection()
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      fake.finishJob('j1', ['m-1', 'm-2'], { ...IDLE, storage: TWO_IMAGES })
      await vi.advanceTimersByTimeAsync(1_000)
    })
    await act(async () => {
      fake.restoreConnection()
      // sse.ts reopens a dropped stream after SSE_RETRY_MS (3 s).
      await vi.advanceTimersByTimeAsync(3_000)
      await vi.advanceTimersByTimeAsync(50)
    })
    vi.useRealTimers()

    await waitFor(() => expect(finishedJobShown(['m-1', 'm-2']), 'the finished job with its media item IDs').not.toBeNull(), { timeout: 3_000 })
    expect(marker.isConnected, 'the page was not reloaded').toBe(true)
  })

  it('MGEN-W-003.1 a remote and a local browser follow a job through the daemon only and never address ComfyUI', async () => {
    const remote = await openApp('/workspace/chat', 'remote_with_media')
    const remoteSockets = watchSockets()
    for (const [step, percent] of [
      [3, 15.2],
      [12, 42.7],
    ]) {
      await publish(remote, rendering(step, 20, percent, 1))
    }
    const opened = await openPanel(userEvent.setup())
    expect(textIn(opened, 'mgen.status.running_job')).toContain(RENDERING_LINE)
    expect(comfyuiDestinations(remote, remoteSockets), 'remote browser').toEqual([])
    expect(remote.requests.filter((request) => new URL(request.href).origin !== 'http://localhost:3000')).toEqual([])
    app?.unmount()
    app = undefined
    remote.uninstall()
    localStorage.clear()

    const local = await openApp(COMFYUI_SETTINGS)
    const localSockets = watchSockets()
    await followRender(local)
    expect(comfyuiDestinations(local, localSockets), 'local browser').toEqual([])
    expect(local.requests.filter((request) => new URL(request.href).origin !== 'http://localhost:3000')).toEqual([])
  })
})
