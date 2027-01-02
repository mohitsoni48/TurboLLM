// The real createApp over a real config store in a temp data folder, with the Computer service built on fakes.
// No port is opened: requests go through app.request.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Hono } from 'hono'
import { hashKey } from '../../auth'
import { ConfigStore } from '../../config/config'
import type { Deps } from '../../deps'
import { createApp } from '../../server'
import { tmpDir } from '../tmp'
import {
  type ComputerPorts, type ComputerService, FakeBrowsers, FakeClock, FakeDesktop, type Overview, type PendingRequest, type Run,
  type RunState, ScriptedModel,
} from './computer-fakes'
import { loadComputer } from './computer-load'

export const RAW_KEY = 'tllm-computercomputercomputercomputercom1'

const UNTIL_TIMEOUT_MS = 20_000

export interface Caller {
  remote?: boolean
  key?: string
}

export interface HarnessOptions {
  enabled?: boolean
  desktop?: FakeDesktop
  /** Whether the loaded model sees images, as a screen task needs. */
  vision?: boolean
  dataDir?: string
  ids?: FakeBrowsers['ids']
  /** Replaces ports with real adapters; receives the daemon deps the harness built. */
  ports?: (deps: Deps) => Partial<ComputerPorts> | Promise<Partial<ComputerPorts>>
  deps?: Record<string, unknown>
}

export type Harness = Awaited<ReturnType<typeof createHarness>>

function configure(dataDir: string, enabled: boolean): ConfigStore {
  const store = ConfigStore.load(join(dataDir, 'config.json'))
  store.update((c) => {
    Object.assign(c.daemon.experimental, { computer: enabled })
    if (!c.apiKeys.some((k) => k.id === 'k1')) {
      c.apiKeys.push({ id: 'k1', name: 'mine', hash: hashKey(RAW_KEY), prefix: RAW_KEY.slice(0, 12), createdAt: '', lastUsedAt: null })
    }
  })
  return store
}

export async function createHarness(options: HarnessOptions = {}) {
  const dataDir = options.dataDir ?? tmpDir('tllm-computer-')
  const store = configure(dataDir, options.enabled ?? true)
  const model = new ScriptedModel()
  if (model.model && options.vision) model.model.vision = true
  const browsers = new FakeBrowsers()
  if (options.ids) browsers.ids = options.ids
  const clock = new FakeClock()
  const desktop = options.desktop ?? new FakeDesktop()
  const own = { appPort: 6996, enginePorts: [6997], publishedHosts: ['box.example-tunnel.net'], machineNames: ['devbox'] }
  const deps = {
    version: 'test',
    store,
    db: new Proxy({}, { get: () => () => [] }),
    telemetry: { firstUse: () => {}, useFeature: () => {} },
    manager: { status: () => ({ state: 'stopped', model: null }) },
    ...options.deps,
  } as unknown as Deps

  const { createComputerService } = await loadComputer('computer-service')
  const ports: ComputerPorts = {
    store,
    model,
    desktopAvailable: () => true,
    desktop,
    locator: browsers,
    launcher: browsers,
    ownAddresses: () => own,
    resolver: async () => ['93.184.216.34'],
    clock,
    ...(await options.ports?.(deps)),
  }
  const service: ComputerService = createComputerService(ports)
  Object.assign(deps, { computer: service })
  const app = createApp(deps)

  return { app, deps, store, dataDir, model, browsers, page: browsers.page, clock, own, service, desktop, ...client(app, store) }
}

function sender(app: Hono, store: ConfigStore) {
  return async function send(method: string, path: string, body?: unknown, caller: Caller = {}) {
    // A remote caller: a LAN peer on an open LAN, the setting that needs no key anywhere else.
    if (caller.remote) store.update((c) => { c.daemon.lanBind = true; c.daemon.requireApiKey = false })
    const remoteAddress = caller.remote ? '192.168.1.50' : '127.0.0.1'
    const socket = { localPort: 6996, remoteAddress, remotePort: 55555, remoteFamily: 'IPv4' }
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' }
    if (caller.key) headers['X-TurboLLM-Auth'] = caller.key
    const init = { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }
    const res = await app.request(path, init, { incoming: { socket } } as never)
    const stream = res.headers.get('content-type')?.includes('text/event-stream')
    if (stream) await res.body?.cancel()
    const text = stream ? '' : await res.text()
    return { status: res.status, body: parsed(text), text }
  }
}

/** The JSON answered, or null for a picture or an empty answer. */
function parsed(text: string): any {
  return text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null
}

function client(app: Hono, store: ConfigStore) {
  const send = sender(app, store)
  const api = (method: string, path: string, body?: unknown, caller?: Caller) =>
    send(method, `/api/v1/computer${path}`, body, caller)

  async function overview(): Promise<Overview> {
    const res = await api('GET', '')
    assert.equal(res.status, 200, res.text)
    return res.body
  }

  async function start(task = 'Read the news', caller?: Caller): Promise<string> {
    const res = await api('POST', '/runs', { task }, caller)
    assert.ok(res.status < 300, `start answered ${res.status}: ${res.text}`)
    return res.body.id
  }

  async function run(id: string): Promise<Run> {
    const res = await api('GET', `/runs/${id}`)
    assert.equal(res.status, 200, res.text)
    return res.body
  }

  async function until(id: string, ready: (run: Run) => boolean, what: string): Promise<Run> {
    let last = await run(id)
    // Wall-clock time: a run in a real browser takes seconds, however long one poll takes.
    for (const end = performance.now() + UNTIL_TIMEOUT_MS; !ready(last); ) {
      assert.ok(performance.now() < end, `run never reached ${what}: ${JSON.stringify(last)}`)
      await sleep(5)
      last = await run(id)
    }
    return last
  }

  const state = (id: string, wanted: RunState) => until(id, (r) => r.state === wanted, wanted)

  async function pending(id: string): Promise<PendingRequest> {
    const r = await until(id, (x) => x.pending !== null, 'a pending request')
    return r.pending as PendingRequest
  }

  const answer = (id: string, requestId: string, action: string, text?: string, caller?: Caller) =>
    api('POST', `/runs/${id}/requests/${requestId}`, { action, text }, caller)

  const stop = (id: string, caller?: Caller) => api('POST', `/runs/${id}/stop`, undefined, caller)

  return { send, api, overview, start, run, until, state, pending, answer, stop }
}

/** A Manager in one state. Any other method a real adapter calls (a listener to add, an identity to read) answers
 *  one unchanging value, so the model never reads as lost. */
export function fakeManager(status: object, target: string | null, methods: Record<string, unknown> = {}): object {
  const unchanged = () => {}
  const known: Record<string, unknown> = { status: () => status, target: () => target, currentOpts: () => null, hold: () => unchanged, ...methods }
  return new Proxy(known, { get: (all, name: string) => all[name] ?? (() => unchanged) })
}

/** Every file under `dir`, but for the browser profile, as one string: what a saved value could be read from. */
export function savedText(dir: string): string {
  let out = ''
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out += name === 'profile' ? '' : savedText(path)
    else out += readFileSync(path, 'utf8')
  }
  return out
}
