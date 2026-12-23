// The browser side of flow:dlsf-run-log-save and flow:dlsf-run-log-remote (plan section 3.9): a daemon launched by
// daemon-launch.ts, the web app served by Vite in front of it, and an observer on a page that records every request
// with what started it (page.on('request') and the Chrome DevTools Protocol's Network.requestWillBeSent), every object
// URL the page creates (an init script installed before the page loads) and every download, and a log of every request
// the web app's proxy forwards to the daemon. Chrome fetches a download in the browser process, which neither the
// page's request events nor its DevTools session report (DLSF-SF-14), so the proxy log is where the browser's own fetch
// of a download is seen. Everything listens on loopback; no request leaves this machine.
import { type ChildProcessByStdio, spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import type { BrowserContext, CDPSession, Download, Page } from '@playwright/test'
import { createServer, type ProxyOptions, type ViteDevServer } from 'vite'
import { type DaemonVariant, type LaunchedDaemon, READY_LINE } from './launch-contract'

const WEB_ROOT = join(import.meta.dirname, '..', '..', '..')
const DAEMON_ROOT = join(WEB_ROOT, '..')
const LAUNCHER = join('web', 'e2e', 'dlsf', 'test', 'daemon-launch.ts')
const LAUNCH_DEADLINE_MS = 60_000
const AUTH_STORAGE_KEY = 'tllm.authToken'
const OBJECT_URL_COUNTER = '__dlsfObjectUrls'
const AUTH_HEADER = 'x-turbollm-auth'

/** A launched daemon process; `stop` closes its standard input and waits for it to exit. */
export interface DaemonProcess {
  daemon: LaunchedDaemon
  stop(): Promise<void>
}

export async function launchDaemon(variant: DaemonVariant): Promise<DaemonProcess> {
  const child = spawn('npx', ['tsx', LAUNCHER, variant], { cwd: DAEMON_ROOT, stdio: ['pipe', 'pipe', 'inherit'] })
  const daemon = await readyLine(child)
  return {
    daemon,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve()
        child.once('exit', () => resolve())
        child.stdin.end()
      }),
  }
}

function readyLine(child: ChildProcessByStdio<Writable, Readable, null>): Promise<LaunchedDaemon> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the daemon did not report ready within ${LAUNCH_DEADLINE_MS} ms`)), LAUNCH_DEADLINE_MS)
    child.once('exit', (code) => reject(new Error(`the daemon launcher exited with ${code} before it was ready`)))
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.startsWith(`${READY_LINE} `)) return
      clearTimeout(timer)
      resolve(JSON.parse(line.slice(READY_LINE.length + 1)) as LaunchedDaemon)
    })
  })
}

/** How the page reaches the daemon: as this computer's own browser, or as another device on the LAN. */
export type BrowserPlace = 'this-computer' | 'remote-device'

/** The LAN name a remote device's requests carry. The daemon listens on loopback only, so the remote device's requests
 *  reach it through a Vite proxy that sends this Host, which lanAuth judges as a LAN request (a key is required). */
const REMOTE_HOST = 'turbollm-desktop.lan'

/** One request the web app's proxy forwarded to the daemon's API, as the browser sent it. */
export interface ForwardedRequest {
  method: string
  path: string
  /** The browser's `Sec-Fetch-Mode`: `navigate` for a navigation or a download, `cors` or `same-origin` for script. */
  fetchMode: string | null
  /** Whether the request carried the web app's API key header. */
  carriesKey: boolean
}

/** The web app served in front of a daemon, and every API request it has forwarded so far. */
export interface ServedWebApp {
  origin: string
  forwarded: readonly ForwardedRequest[]
  close(): Promise<void>
}

/** Serves the web app with its API proxied to `daemon`, recording each API request the proxy forwards. */
export async function serveWebApp(daemon: LaunchedDaemon, place: BrowserPlace): Promise<ServedWebApp> {
  const daemonPort = new URL(daemon.origin).port
  const headers = place === 'remote-device' ? { host: `${REMOTE_HOST}:${daemonPort}` } : undefined
  const forwarded: ForwardedRequest[] = []
  const recordForwarded: ProxyOptions['configure'] = (proxy) => {
    proxy.on('proxyReq', (_outgoing, incoming: IncomingMessage) => forwarded.push(forwardedRequest(incoming)))
  }
  const server: ViteDevServer = await createServer({
    root: WEB_ROOT,
    configFile: join(WEB_ROOT, 'vite.config.ts'),
    logLevel: 'error',
    clearScreen: false,
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      proxy: { '/api': { target: daemon.origin, ws: false, headers, configure: recordForwarded }, '/healthz': daemon.origin, '/v1': daemon.origin },
    },
  })
  await server.listen()
  const address = server.httpServer?.address()
  if (!address || typeof address === 'string') throw new Error('Vite did not bind a port')
  return { origin: `http://127.0.0.1:${address.port}`, forwarded, close: () => server.close() }
}

function forwardedRequest(incoming: IncomingMessage): ForwardedRequest {
  const fetchMode = incoming.headers['sec-fetch-mode']
  return {
    method: incoming.method ?? '',
    path: new URL(incoming.url ?? '', 'http://proxy.invalid').pathname,
    fetchMode: typeof fetchMode === 'string' ? fetchMode : null,
    carriesKey: AUTH_HEADER in incoming.headers,
  }
}

/** Stores the remote browser's API key where the web app reads it, before any page loads. */
export async function signInWithKey(context: BrowserContext, key: string): Promise<void> {
  await context.addInitScript(([storageKey, value]) => window.localStorage.setItem(storageKey, value), [AUTH_STORAGE_KEY, key] as const)
}

/** One request the page made: what the browser reported, and what the DevTools Protocol says started it. */
export interface ObservedRequest {
  url: string
  method: string
  /** Playwright's resource type: `fetch` or `xhr` for page script, `document` or `other` for a navigation or download. */
  resourceType: string
  /** Network.requestWillBeSent's `type` (`Fetch`, `XHR`, `Document`, `Other`), when the protocol reported it. */
  protocolType: string | null
  /** Network.requestWillBeSent's `initiator.type` (`script`, `parser`, `other`), when the protocol reported it. */
  initiatorType: string | null
}

type RequestWillBeSent = { request: { url: string; method: string }; type?: string; initiator: { type: string } }

/** Records what a page requests, the object URLs it creates and what it downloads. Attach before the first goto. */
export class RunLogObserver {
  readonly downloads: Download[] = []
  private readonly requests: Array<{ url: string; method: string; resourceType: string }> = []
  private readonly protocol: RequestWillBeSent[] = []

  private constructor(private readonly page: Page) {}

  static async attach(page: Page): Promise<RunLogObserver> {
    const observer = new RunLogObserver(page)
    await page.addInitScript((counter) => {
      const created = { count: 0 }
      Object.defineProperty(window, counter, { get: () => created.count })
      const createObjectURL = URL.createObjectURL.bind(URL)
      URL.createObjectURL = (object: Blob | MediaSource) => {
        created.count += 1
        return createObjectURL(object)
      }
    }, OBJECT_URL_COUNTER)
    page.on('request', (request) => observer.requests.push({ url: request.url(), method: request.method(), resourceType: request.resourceType() }))
    page.on('download', (download) => observer.downloads.push(download))
    const session: CDPSession = await page.context().newCDPSession(page)
    await session.send('Network.enable')
    session.on('Network.requestWillBeSent', (event) => observer.protocol.push(event as RequestWillBeSent))
    return observer
  }

  /** Every request to exactly `path`. */
  requestsTo(path: string): ObservedRequest[] {
    return this.observed((pathname) => pathname === path)
  }

  /** Every request to a path under `prefix`. */
  requestsUnder(prefix: string): ObservedRequest[] {
    return this.observed((pathname) => pathname.startsWith(prefix))
  }

  private observed(matches: (pathname: string) => boolean): ObservedRequest[] {
    return this.requests
      .filter((request) => matches(new URL(request.url).pathname))
      .map((request) => {
        const reported = this.protocol.find((event) => event.request.url === request.url && event.request.method === request.method)
        return { ...request, protocolType: reported?.type ?? null, initiatorType: reported?.initiator.type ?? null }
      })
  }

  /** The object URLs the page has created since it loaded. */
  objectUrlsCreated(): Promise<number> {
    return this.page.evaluate((counter) => (window as unknown as Record<string, number>)[counter], OBJECT_URL_COUNTER)
  }
}

/** Whether a request was made by the page's own script (fetch or XMLHttpRequest), not by a navigation or download. */
export function isPageScriptRequest(request: ObservedRequest): boolean {
  return request.resourceType === 'fetch' || request.resourceType === 'xhr' || request.protocolType === 'Fetch' || request.protocolType === 'XHR'
}

/** The run log read's answer, fetched once by the contract client as checks.md's `expected`. */
export async function expectedRunLog(daemon: LaunchedDaemon): Promise<{ name: string; bytes: Buffer }> {
  const res = await fetch(`${daemon.origin}/api/v1/bench/log`)
  if (res.status !== 200) throw new Error(`the run log read answered ${res.status}`)
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1]
  if (!name) throw new Error('the run log read named no file')
  return { name, bytes: Buffer.from(await res.arrayBuffer()) }
}
