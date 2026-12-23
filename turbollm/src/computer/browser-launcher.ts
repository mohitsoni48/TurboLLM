// Starts the controlled browser: a visible window of an installed browser, with its own profile, tied to the daemon's
// life, driven over a pipe (no debugging port) and with the browser's own protections left on. A start that fails is
// not tried again with fewer of them (CU-C-025.5).
import { ignore } from './ignore'
import type { ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { ChromePipeTransport } from '../artifacts/screenshot'
import { killTetheredTree, spawnTethered } from '../util/tether'
import { type BrowserGateway, type GatewayAccess, resolveHost } from './browser-gateway'
import { PuppeteerBrowser } from './controlled-browser'
import type { BrowserLauncher, ControlledBrowser, InstalledBrowser } from './ports'

const START_TIMEOUT_MS = 30_000
/** After Browser.close, how long the browser may take to write its profile and exit before it is killed. */
const CLOSE_GRACE_MS = 8_000

const ARGS = [
  '--remote-debugging-pipe',
  '--no-first-run',
  '--no-default-browser-check',
  // Closing the window ends the browser, so that closing it stops the run.
  '--disable-background-mode',
  '--disable-background-networking',
  '--disable-sync',
  '--disable-quic',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-crashpad-for-testing',
  // A step through the history then asks for its page again, so that it passes the request guard like any load.
  '--disable-features=BackForwardCache',
  // WebRTC may only send through the proxy, which carries no UDP: none leaves the browser.
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
]

/** All traffic through the gateway, loopback included, which Chrome would otherwise connect to directly. */
const proxyArgs = (access: GatewayAccess) => [`--proxy-server=${access.server}`, '--proxy-bypass-list=<-loopback>']

const exited = (child: ChildProcess, ms: number): Promise<boolean> => new Promise((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) return resolve(true)
  const timer = setTimeout(() => resolve(false), ms)
  child.once('exit', () => { clearTimeout(timer); resolve(true) })
})

export interface LauncherOptions {
  /** Tests only: arguments added to the browser's. */
  extraArgs: string[]
  /** The daemon's proxy. Without one the browser connects directly; only a test with no daemon leaves it out. */
  gateway?: BrowserGateway
  /** What a host name resolves to, for the rule about public pages and local addresses. */
  resolver?: (host: string) => Promise<string[]>
}

async function launch(options: LauncherOptions, browser: InstalledBrowser, profileDir: string): Promise<ControlledBrowser> {
  const { default: puppeteer } = await import('puppeteer-core')
  mkdirSync(profileDir, { recursive: true })
  const access = options.gateway?.open() ?? null
  const args = [`--user-data-dir=${profileDir}`, ...ARGS, ...(access ? proxyArgs(access) : []), ...options.extraArgs, 'about:blank']
  const child = spawnTethered(browser.executable, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }, { kind: 'chrome' })
  let spawnError: Error | null = null
  child.on('error', (e) => { spawnError = e })
  let connected: Awaited<ReturnType<typeof puppeteer.connect>> | null = null
  const stop = async (): Promise<void> => {
    access?.close()
    const closing = connected?.close().catch(ignore)
    if (!await exited(child, CLOSE_GRACE_MS)) killTetheredTree(child, 'SIGKILL')
    await exited(child, CLOSE_GRACE_MS)
    await closing
  }
  try {
    connected = await Promise.race([
      puppeteer.connect({
        transport: new ChromePipeTransport(child.stdio[3] as Writable, child.stdio[4] as Readable),
        defaultViewport: null,
      }),
      sleep(START_TIMEOUT_MS, null, { ref: false }).then(() => { throw new Error('The browser did not answer.') }),
    ])
    const controlled = new PuppeteerBrowser(connected, access, stop, options.resolver ?? resolveHost)
    await controlled.start()
    return controlled
  } catch (e) {
    await stop()
    throw spawnError ?? e
  }
}

export function createBrowserLauncher(options: LauncherOptions): BrowserLauncher {
  return { launch: ({ browser, profileDir }) => launch(options, browser, profileDir) }
}
