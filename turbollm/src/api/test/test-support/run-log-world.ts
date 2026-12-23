// The world of contract:dlsf-run-log-address: a real test daemon with Turbo Link on, the gallery boot seam's manual
// clock driving the transfer addresses (plan section 5.7 issues run log addresses from the gallery's TransferTokens),
// the auto-tune fixture's run log, and the callers the contract names. Every caller reaches the daemon in process or
// on loopback; nothing leaves this machine.
import assert from 'node:assert/strict'
import { provisionTunnelApiKey } from '../../../auth'
import { type MediaDaemon, ManualClock, bootMediaDaemon } from '../../../media/test/test-support/media-daemon'
import { type ConfigDirDaemon, IngressCaller, bootFromConfigDir, enableTurboLink } from '../../../media/test/test-support/store-access'
import type { Config } from '../../../config/config'
import { recordFinishedRunLog } from './run-log-fixture'

export const RUN_LOG_READ = '/api/v1/bench/log'
export const RUN_LOG_ADDRESS = '/api/v1/bench/log/address'
export const TRANSFER_ADDRESS_PATTERN = /^\/api\/v1\/media-transfer\/([A-Za-z0-9_-]{43,})$/

const LAN_HOST = '192.168.1.10'
const LAN_PEER = '192.168.1.77'
const LAN_BIND = '0.0.0.0'
const CALL_DEADLINE_MS = 30_000

type Daemon = MediaDaemon | ConfigDirDaemon

/** Sends `method path` as one caller and answers the raw response. */
export type Caller = (method: string, path: string) => Promise<Response>

/** A run log address request's answer: its status, its error code and the address, when one was issued. */
export interface AddressAnswer {
  status: number
  code: string | null
  message: string | null
  url: string | null
  expiresAt: number | null
}

/** A use of an address: its status, the content-disposition and the bytes served. */
export interface Served {
  status: number
  disposition: string | null
  bytes: Buffer
}

export interface RunLogWorldOptions {
  /** Whether the auto-tune fixture's run log is recorded (the default) or the daemon holds none. */
  runLog?: 'finished' | 'none'
}

/** A daemon of the contract with its manual address clock, restartable on the same data folder. */
export class RunLogWorld {
  private constructor(
    private current: Daemon,
    readonly clock: ManualClock,
    private readonly dataDir: string,
  ) {}

  static async boot(t: { after(fn: () => Promise<void>): void }, options: RunLogWorldOptions = {}): Promise<RunLogWorld> {
    const clock = new ManualClock(Date.UTC(2026, 11, 22, 12))
    const daemon = await bootMediaDaemon({ gallery: { clock }, configure: requireKeysWithTurboLink })
    const world = new RunLogWorld(daemon, clock, daemon.dataDir)
    t.after(() => world.current.stop())
    if (options.runLog !== 'none') recordFinishedRunLog(daemon.deps.bench)
    return world
  }

  get daemon(): Daemon {
    return this.current
  }

  /** The owner on this computer: loopback, no credential. */
  get owner(): Caller {
    const origin = this.current.origin
    return (method, path) => fetch(`${origin}${path}`, { method, signal: AbortSignal.timeout(CALL_DEADLINE_MS) })
  }

  /** A device on the LAN presenting `key` (or none), with "Require an API key" on. The test daemon listens on loopback
   *  only, where lanAuth enforces nothing for a LAN address, so until `close` the daemon is marked LAN-exposed as a
   *  `0.0.0.0` bind marks it (deps.bindHost, read by isLanExposed); its listener stays on loopback. */
  lanCaller(key?: string): { caller: Caller; close(): void } {
    const deps = this.current.deps
    const boundBefore = deps.bindHost
    deps.bindHost = LAN_BIND
    const app = this.current.app
    const headers: Record<string, string> = { Host: `${LAN_HOST}:${deps.bindPort}`, ...(key ? { Authorization: `Bearer ${key}` } : {}) }
    const socket = { remoteAddress: LAN_PEER, remotePort: 55_555, remoteFamily: 'IPv4', localPort: deps.bindPort }
    const caller: Caller = (method, path) => Promise.resolve(app.request(path, { method, headers, signal: AbortSignal.timeout(CALL_DEADLINE_MS) }, { incoming: { socket } } as never))
    return {
      caller,
      close: () => {
        deps.bindHost = boundBefore
      },
    }
  }

  /** Provisions an ordinary API key K (a remote browser's key) and answers its raw value and ID. */
  provisionKey(label: string): { key: string; keyId: string } {
    const key = provisionTunnelApiKey(this.current.deps, label)
    const stored = this.current.deps.store.read().apiKeys.find((k) => k.name.startsWith(`${label}-`))
    assert.ok(stored, `the key ${label} is stored`)
    return { key, keyId: stored.id }
  }

  /** Revokes an API key as the owner does in Developer → API Keys (DELETE /api/v1/keys/:id on loopback). */
  async revokeKey(keyId: string): Promise<void> {
    const res = await this.owner('DELETE', `/api/v1/keys/${encodeURIComponent(keyId)}`)
    assert.equal(res.status, 200, `revoking ${keyId} answered ${res.status}`)
  }

  /** A remote browser on the tunnel ingress presenting `token`; close it when done. */
  ingress(token: string): IngressCaller {
    return IngressCaller.forToken(this.current, token)
  }

  /** Stops the daemon and boots it again on the same data folder and clock, with the run log recorded again so a
   *  not-found answer cannot come from a missing log. */
  async restart(): Promise<void> {
    await this.current.stop()
    this.current = await bootFromConfigDir(this.dataDir, { platform: 'desktop', gallery: { clock: this.clock } })
    recordFinishedRunLog(this.current.deps.bench)
  }
}

/** Asks for a run log address as `caller`. */
export async function askRunLogAddress(caller: Caller): Promise<AddressAnswer> {
  const res = await caller('POST', RUN_LOG_ADDRESS)
  const body = parseJson(await res.text())
  const error = body.error as { code?: string; message?: string } | undefined
  return {
    status: res.status,
    code: error?.code ?? null,
    message: error?.message ?? null,
    url: typeof body.url === 'string' ? body.url : null,
    expiresAt: typeof body.expires_at === 'number' ? body.expires_at : null,
  }
}

/** Uses an address as a browser's download manager does: no credential. */
export async function downloadFrom(caller: Caller, url: string): Promise<Served> {
  const res = await caller('GET', url)
  return { status: res.status, disposition: res.headers.get('content-disposition'), bytes: Buffer.from(await res.arrayBuffer()) }
}

/** The run log read's answer as `caller`: its status and error code. */
export async function readRunLog(caller: Caller): Promise<{ status: number; code: string | null }> {
  const res = await caller('GET', RUN_LOG_READ)
  const error = parseJson(await res.text()).error as { code?: string } | undefined
  return { status: res.status, code: error?.code ?? null }
}

function requireKeysWithTurboLink(config: Config): void {
  enableTurboLink(config)
  config.daemon.requireApiKey = true
}

function parseJson(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch (error) {
    if (error instanceof SyntaxError) return {}
    throw error
  }
}
