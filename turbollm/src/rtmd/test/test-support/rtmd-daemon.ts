// The route-modules daemon (checks.md, Harness): the real daemon booted in process by the test daemon harness the route
// suites already use (test-support/test-daemon.ts), with the External Chat API enabled, LAN-exposed with "Require an
// API key" on, and the stores fresh. Its chat engine is the scripted engine (scripted-engine.ts) behind the daemon's
// own Manager, which is made to report one model loaded, as forward-chat-model.ts does: no engine process is spawned.
// Hold control stands in at the ComfyGuard boundary the chat hold reads (media/chat-hold.ts): the test starts a hold
// and ends it with the model back, with none, or with one that cannot hear. Every caller of the Harness calls the app
// in process on the socket it arrives on (as whoami-callers.ts does); the body-cap check uses the real listener.
// Every mock is a node:test mock of the test's context and the daemon stops in `t.after`.
import type { TestContext } from 'node:test'
import { hashKey } from '../../../auth'
import type { CodeSessionRunner } from '../../../code/code-run-manager'
import type { Config, Engine } from '../../../config/config'
import type { StartOpts, Status } from '../../../engines/manager'
import { LINK_CAPABILITIES } from '../../../link/types'
import { IngressCaller } from '../../../media/test/test-support/store-access'
import { bootTestDaemon, type TestDaemon } from '../../../test-support/test-daemon'
import { tmpDir } from '../../../test-support/tmp'
import { ScriptedEngine } from './scripted-engine'

export const EXT_CHAT_STORE = new URL('../../../media/test/test-support/ext-chat-store.ts', import.meta.url).pathname
export const EXT_TENANT = 'acme'
export const MODEL_KEY = 'rtmd-model'
export const MODEL_NAME = 'RTMD Model'
const MODEL_CTX = 32_768
/** The fixed clock's time: 2026-03-04T05:06:07Z. */
export const FIXED_NOW = Date.UTC(2026, 2, 4, 5, 6, 7)
export const MCP_AGENT_ID = 'rtmd-mcp-agent'
export const PLAIN_AGENT_ID = 'rtmd-plain-agent'
const LAN_ADDRESS = '192.168.1.50'
const LAN_HOST = '192.168.1.20'

/** The stored keys of the Harness: a full LAN key K, a second full key K2, ext keys E1 and E2 of one tenant with every
 *  scope, and E3 of that tenant without `runs:write`. */
export const KEYS = {
  K: { id: 'rtmd-k', raw: 'tllm-rtmdlankeyrtmdlankeyrtmdlankeyrtmdl01' },
  K2: { id: 'rtmd-k2', raw: 'tllm-rtmdlankeytwortmdlankeytwortmdlank02' },
  E1: { id: 'rtmd-e1', raw: 'tllm-rtmdextkeyonertmdextkeyonertmdextk03', tenant: EXT_TENANT, scopes: ['chats:read', 'chats:write', 'runs:write'] },
  E2: { id: 'rtmd-e2', raw: 'tllm-rtmdextkeytwortmdextkeytwortmdextk04', tenant: EXT_TENANT, scopes: ['chats:read', 'chats:write', 'runs:write'] },
  E3: { id: 'rtmd-e3', raw: 'tllm-rtmdextkeythreertmdextkeythreertmd05', tenant: EXT_TENANT, scopes: ['chats:read', 'chats:write'] },
} as const
export type KeyName = keyof typeof KEYS

/** Where a caller's request arrives, and the key it presents. */
export type Caller =
  | { from: 'host'; key?: KeyName }
  /** `open`: the daemon is LAN-exposed with "Require an API key" off while this request is admitted (an open LAN). */
  | { from: 'lan'; key?: KeyName; open?: boolean }
  | { from: 'remote' }

export const HOST: Caller = { from: 'host' }
export const LAN_KEYLESS: Caller = { from: 'lan' }
export const LAN_K: Caller = { from: 'lan', key: 'K' }
export const REMOTE: Caller = { from: 'remote' }
/** A keyless peer on an open LAN: the caller the chat conversation gate and the Code key check refuse. */
export const OPEN_LAN: Caller = { from: 'lan', open: true }

export interface RequestInit {
  method?: string
  /** The body exactly as sent: a string is sent as is (a malformed body too); anything else as its JSON. */
  body?: unknown
  headers?: Record<string, string>
  signal?: AbortSignal
}

export interface RtmdDaemonOptions {
  /** Change the configuration before boot (titles, memory, an agent with an MCP tool). */
  configure?: (c: Config) => void
  /** LAN-exposed with "Require an API key" on (default true). */
  lanRequired?: boolean
}

/** The model the stand-in Manager reports, or none. */
export interface ModelState {
  up: boolean
  hears: boolean
  speaks: boolean
  engineKind: string
  ctx: number
  /** Where the model is served when not the scripted engine (the fake realtime engine of a spoken reply). */
  url?: string
}

export class RtmdDaemon {
  readonly model: ModelState = { up: true, hears: true, speaks: false, engineKind: 'llama-server', ctx: MODEL_CTX }
  readonly hold: HoldControl
  private readonly stopHooks: (() => void | Promise<void>)[] = []
  private remoteCaller: IngressCaller | null = null

  private constructor(
    readonly t: TestContext,
    readonly daemon: TestDaemon,
    readonly engine: ScriptedEngine,
  ) {
    this.hold = new HoldControl(this)
  }

  static async boot(t: TestContext, opts: RtmdDaemonOptions = {}): Promise<RtmdDaemon> {
    const engine = await ScriptedEngine.start()
    const daemon = await bootTestDaemon((c) => configure(c, opts))
    const rtmd = new RtmdDaemon(t, daemon, engine)
    t.after(() => rtmd.stop())
    rtmd.standInManager()
    rtmd.hold.attach()
    if (opts.lanRequired ?? true) rtmd.requireKeyOnLan()
    return rtmd
  }

  get deps() {
    return this.daemon.deps
  }

  get db() {
    return this.daemon.deps.db
  }

  /** The real listener's origin, for requests that need a socket of their own (the body cap). */
  get origin(): string {
    return this.daemon.origin
  }

  get port(): number {
    return this.daemon.deps.bindPort ?? 0
  }

  atStop(hook: () => void | Promise<void>): void {
    this.stopHooks.push(hook)
  }

  async stop(): Promise<void> {
    for (const hook of this.stopHooks.splice(0).reverse()) await hook()
    await this.engine.stop()
    await this.daemon.stop()
  }

  /** The daemon LAN-exposed with "Require an API key" on. The listener stays on loopback; only the setting the
   *  admission reads changes. */
  requireKeyOnLan(): void {
    this.deps.store.update((c) => {
      c.daemon.lanBind = true
      c.daemon.requireApiKey = true
    })
  }

  /** Date reads `now` until the returned reset (an export's file name, which names the time it was made). */
  fixedClock(now = FIXED_NOW): () => void {
    this.t.mock.timers.enable({ apis: ['Date'], now })
    return () => this.t.mock.timers.reset()
  }

  /** The process's local time zone is `zone` until the returned reset, or the test's end (token usage groups by local
   *  day and hour). */
  fixedZone(zone = 'UTC'): () => void {
    const before = process.env.TZ
    const reset = () => {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
    process.env.TZ = zone
    this.t.after(reset)
    return reset
  }

  /** Makes `model` name a linked computer that is down, as the model router answers for one (Turbo Link). */
  linkDown(model: string): void {
    const router = this.deps.modelRouter
    const original = router.resolveRemoteTarget.bind(router)
    this.t.mock.method(router, 'resolveRemoteTarget', (requested: string) =>
      requested === model ? { status: 503, message: 'The linked computer down-host is not reachable.' } : original(requested),
    )
  }

  /** Moves the fixed clock on by `ms`. */
  advanceClock(ms: number): void {
    this.t.mock.timers.tick(ms)
  }

  /** Replaces the Code agent behind every session with `runner` (CodeRunManager's runner seam). */
  scriptCodeRunner(runner: CodeSessionRunner): void {
    ;(this.deps.codeRuns as unknown as { runner: CodeSessionRunner }).runner = runner
  }

  /** `method path` as `caller`, answered by the daemon's app in process. */
  async call(caller: Caller, path: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = { 'Sec-Fetch-Site': 'same-origin', ...bodyHeaders(init.body), ...init.headers }
    const request = { method: init.method ?? 'GET', headers, body: bodyText(init.body), signal: init.signal }
    if (caller.from === 'remote') return this.remote().response(request.method, path, { ...request, headers })
    if (caller.key) headers.Authorization = `Bearer ${KEYS[caller.key].raw}`
    const socket = caller.from === 'host' ? { localPort: this.port, remoteAddress: '127.0.0.1' } : { localPort: this.port, remoteAddress: LAN_ADDRESS }
    if (caller.from === 'lan') headers.Host ??= `${LAN_HOST}:${this.port}`
    const env = { incoming: { socket: { ...socket, remotePort: 55_555, remoteFamily: 'IPv4' } } }
    if (caller.from !== 'lan' || !caller.open) return this.daemon.app.request(path, request, env as never)
    const required = this.deps.store.snapshot().daemon.requireApiKey
    this.deps.store.update((c) => {
      c.daemon.requireApiKey = false
    })
    try {
      return await this.daemon.app.request(path, request, env as never)
    } finally {
      this.deps.store.update((c) => {
        c.daemon.requireApiKey = required
      })
    }
  }

  /** A JSON call as `caller`: its status, headers and parsed body. */
  async json<T = Record<string, unknown>>(caller: Caller, path: string, init: RequestInit = {}): Promise<{ status: number; headers: Headers; body: T }> {
    const res = await this.call(caller, path, init)
    const text = await res.text()
    return { status: res.status, headers: res.headers, body: (text ? parseOrText(text) : {}) as T }
  }

  /** Revokes stored key `name` through the daemon's own key removal route, as the host. */
  async revoke(name: KeyName): Promise<void> {
    const res = await this.call(HOST, `/api/v1/keys/${KEYS[name].id}`, { method: 'DELETE' })
    if (res.status !== 200) throw new Error(`revoking ${name} answered ${res.status} ${await res.text()}`)
  }

  private remote(): IngressCaller {
    if (!this.remoteCaller) {
      const daemonLike = { deps: this.deps, app: this.daemon.app, origin: this.origin, atStop: (hook: () => void) => this.atStop(hook) }
      this.remoteCaller = IngressCaller.open(daemonLike as never, [...LINK_CAPABILITIES])
    }
    return this.remoteCaller
  }

  /** The daemon's Manager reports the stand-in model while `model.up`, served by the scripted engine. */
  private standInManager(): void {
    const manager = this.deps.manager
    const engine = (): Engine => ({ id: 'rtmd-engine', name: 'RTMD engine', binPath: '/nonexistent', kind: this.model.engineKind, version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '' }) as unknown as Engine
    const info = () => ({ key: MODEL_KEY, name: MODEL_NAME, ctx: this.model.ctx, quant: 'Q4_K_M', vision: true, audio: this.model.hears, ...(this.model.speaks ? { audioOut: true } : {}) })
    this.t.mock.method(manager, 'status', (): Status => {
      const up = this.model.up
      return { state: up ? 'running' : 'stopped', err: null, port: up ? 1 : 0, pid: up ? 1 : 0, model: up ? info() : null, loadElapsedMs: 0 } as Status
    })
    this.t.mock.method(manager, 'target', () => (this.model.up ? (this.model.url ?? this.engine.url) : null))
    this.t.mock.method(manager, 'currentOpts', () => (this.model.up ? ({ engine: engine(), model: info(), modelPath: `/models/${MODEL_KEY}.gguf`, extraArgs: [] } as unknown as StartOpts) : null))
    this.t.mock.method(manager, 'whenModalitiesKnown', async () => {})
  }
}

/** The media-generation hold of the GPU (MGEN-C-031) at the ComfyGuard boundary the chat hold reads: `start` takes the
 *  model out and holds the GPU; `end` brings back the same model, none, or one that cannot hear, then frees it. */
export class HoldControl {
  private holding = false
  private readonly waiters = new Set<() => void>()

  constructor(private readonly rtmd: RtmdDaemon) {}

  attach(): void {
    const guard = this.rtmd.deps.comfy
    if (!guard) throw new Error('the test daemon has no ComfyGuard to hold the GPU with')
    const t = this.rtmd.t
    t.mock.method(guard, 'waitsForGpu', () => this.holding)
    t.mock.method(guard, 'modelKeyLoadedOnRelease', () => (this.holding ? MODEL_KEY : null))
    t.mock.method(guard, 'modelKeyReloading', () => null)
    t.mock.method(guard, 'whenFree', (signal?: AbortSignal) => this.whenFree(signal))
  }

  get isHeld(): boolean {
    return this.holding
  }

  start(): void {
    this.holding = true
    this.rtmd.model.up = false
  }

  end(back: 'same' | 'none' | 'cannot_hear'): void {
    this.rtmd.model.up = back !== 'none'
    if (back === 'cannot_hear') this.rtmd.model.hears = false
    this.holding = false
    for (const go of [...this.waiters]) go()
    this.waiters.clear()
  }

  /** How many requests wait on the hold now. */
  get waiting(): number {
    return this.waiters.size
  }

  private whenFree(signal?: AbortSignal): Promise<void> {
    if (!this.holding) return Promise.resolve()
    return new Promise((resolve) => {
      const go = () => {
        this.waiters.delete(go)
        resolve()
      }
      this.waiters.add(go)
      signal?.addEventListener('abort', go, { once: true })
    })
  }
}

function configure(c: Config, opts: RtmdDaemonOptions): void {
  c.api = { ext: { enabled: true } }
  c.chatStore = { kind: 'module', specifier: EXT_CHAT_STORE, options: { dir: tmpDir('tllm-rtmd-ext-') } } as Config['chatStore']
  c.daemon.autoGenerateTitles = false
  for (const [name, key] of Object.entries(KEYS)) {
    c.apiKeys.push({
      id: key.id,
      name: `rtmd ${name}`,
      hash: hashKey(key.raw),
      prefix: key.raw.slice(0, 12),
      createdAt: '',
      lastUsedAt: null,
      ...('tenant' in key ? { tenant: key.tenant, scopes: [...key.scopes] } : {}),
    })
  }
  c.customAgents.push(
    { id: MCP_AGENT_ID, name: 'rtmd MCP agent', description: '', systemPrompt: '', skillIds: [], tools: ['mcp__rtmd__lookup'] },
    { id: PLAIN_AGENT_ID, name: 'rtmd plain agent', description: '', systemPrompt: '', skillIds: [], tools: ['fetch_url'] },
  )
  opts.configure?.(c)
}

function bodyHeaders(body: unknown): Record<string, string> {
  return body === undefined ? {} : { 'content-type': 'application/json' }
}

function bodyText(body: unknown): string | undefined {
  if (body === undefined) return undefined
  return typeof body === 'string' ? body : JSON.stringify(body)
}

function parseOrText(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return { text }
    throw error
  }
}
