// Credentials of the store's access checks (MGEN-C-070, MGEN-C-071, MGEN-C-072): a remote-access credential reaching
// the daemon on its remote-access ingress socket (the only place a remote-kind grant is honoured, see
// server.systemone-job.test.ts), the Server-Sent Events such a caller reads, Turbo Link tokens minted through the
// existing link administration routes, and a daemon booted from a configuration directory written before boot (the
// previous release's configuration of flow:mgen-link-token-migration).
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { hashKey, provisionRemoteApiKey } from '../../../auth'
import type { Deps } from '../../../deps'
import { decodeLinkString } from '../../../link/link-string'
import type { LinkCapability } from '../../../link/types'
import type { RemoteControl } from '../../../remote/ingress-types'
import type { RemoteProviderId } from '../../../remote/types'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import type { CallResult } from './contract-client'
import type { ReceivedEvent } from './event-log'
import type { MediaDaemon, MediaSeam } from './media-boot-seam'
import { bootOnDataDir } from './forward-restart'

const INGRESS_PORT = 46_997
const TUNNEL_HOST = 'quick-tunnel.trycloudflare.com'
const CALL_DEADLINE_MS = 30_000

/** A daemon booted through the seam builder: its stop puts back the ingress the callers patched. */
type Caller = Pick<MediaDaemon, 'deps' | 'app' | 'origin' | 'atStop'>

/** The remote ingress of one daemon, patched once for every caller and put back once, when the daemon stops
 *  (test-support TSUP-C-031): the ingress and the remote-access provider saved before the first caller (TSUP-SB-4). */
class IngressPatch {
  private static readonly byDaemon = new WeakMap<Deps, IngressPatch>()
  private readonly ingressBefore: Deps['remote']
  private readonly providerBefore: RemoteProviderId

  private constructor(private readonly deps: Deps) {
    this.ingressBefore = deps.remote
    this.providerBefore = deps.store.snapshot().remoteAccess.provider
    deps.store.update((c) => {
      c.remoteAccess.provider = 'cloudflare-quick'
    })
    deps.remote = tunnelIngress()
  }

  /** Patches `daemon`'s ingress on its first caller; later callers find the same patch. */
  static on(daemon: Caller): void {
    if (IngressPatch.byDaemon.has(daemon.deps)) return
    const patch = new IngressPatch(daemon.deps)
    IngressPatch.byDaemon.set(daemon.deps, patch)
    daemon.atStop(() => patch.restore())
  }

  private restore(): void {
    IngressPatch.byDaemon.delete(this.deps)
    this.deps.remote = this.ingressBefore
    this.deps.store.update((c) => {
      c.remoteAccess.provider = this.providerBefore
    })
  }
}

/** The ingress as auth.ts sees it while a tunnel is connected on INGRESS_PORT. */
function tunnelIngress(): RemoteControl {
  return {
    ingressPort: () => INGRESS_PORT,
    activeProvider: () => 'cloudflare-quick',
    url: () => `https://${TUNNEL_HOST}`,
    state: () => ({ kind: 'connected' }),
  } as RemoteControl
}

/** A remote-access credential with `capabilities`, calling the daemon in process as if through its tunnel. */
export class IngressCaller {
  private closed = false

  private constructor(
    private readonly daemon: Caller,
    private readonly token: string,
  ) {}

  /** Mints the credential and calls through the daemon's remote-access ingress (INGRESS_PORT) until the daemon stops. */
  static open(daemon: Caller, capabilities: string[]): IngressCaller {
    IngressPatch.on(daemon)
    return new IngressCaller(daemon, provisionRemoteApiKey(daemon.deps, { kind: 'remote', capabilities: capabilities as LinkCapability[] }))
  }

  /** Calls through the daemon's remote-access ingress with a credential already stored. */
  static forToken(daemon: Caller, token: string): IngressCaller {
    IngressPatch.on(daemon)
    return new IngressCaller(daemon, token)
  }

  /** A raw response to `method path` sent on the ingress socket with the credential. */
  response(method: string, path: string, init: { body?: string | Uint8Array; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
    return this.ingressResponse(method, path, { ...init, headers: { Authorization: `Bearer ${this.token}`, ...init.headers } })
  }

  /** A raw response to `method path` sent on the ingress socket with no credential at all, as a remote browser's
   *  download manager or media element sends it (media-generation/gallery SF-4: the address's token is the credential). */
  responseWithoutCredential(method: string, path: string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
    return this.ingressResponse(method, path, init)
  }

  private ingressResponse(method: string, path: string, init: { body?: string | Uint8Array; headers?: Record<string, string>; signal?: AbortSignal }): Promise<Response> {
    assert.equal(this.closed, false, `a closed remote caller sent ${method} ${path}`)
    const headers = { Host: TUNNEL_HOST, ...init.headers }
    const socket = { localPort: INGRESS_PORT, remoteAddress: '127.0.0.1', remotePort: 55_555, remoteFamily: 'IPv4' }
    const request = { method, headers, body: init.body, signal: init.signal ?? AbortSignal.timeout(CALL_DEADLINE_MS) }
    return Promise.resolve(this.daemon.app.request(path, request, { incoming: { socket } } as never))
  }

  /** A JSON call, answered like ContractClient.call. */
  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<CallResult<T>> {
    const init = body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
    const res = await this.response(method, path, init)
    const parsed = parseBody(await res.text())
    const failure = (parsed.error as CallResult['failure']) ?? null
    return { status: res.status, body: parsed as T, failure }
  }

  /** The bytes and type of a media file read through the tunnel. */
  async mediaFile(mediaId: string): Promise<{ status: number; type: string; bytes: Buffer }> {
    const res = await this.response('GET', `/api/v1/media/${encodeURIComponent(mediaId)}/file`)
    return { status: res.status, type: res.headers.get('content-type') ?? '', bytes: Buffer.from(await res.arrayBuffer()) }
  }

  /** Subscribes to the daemon event channel through the tunnel. */
  async subscribe(): Promise<StreamedEvents> {
    const abort = new AbortController()
    const res = await this.response('GET', '/api/v1/events', { headers: { accept: 'text/event-stream' }, signal: abort.signal })
    return new StreamedEvents(res, abort)
  }

  /** Marks this caller done; the ingress stays patched for the daemon's other callers until the daemon stops. */
  close(): void {
    this.closed = true
  }

  /** Removes this caller's key, and only it, through the owner's real `DELETE /api/v1/keys/:id` on loopback. */
  async revoke(): Promise<void> {
    const hash = hashKey(this.token)
    const key = this.daemon.deps.store.snapshot().apiKeys.find((stored) => stored.hash === hash)
    assert.ok(key, 'the caller’s key is not in the daemon’s key list')
    const res = await fetch(`${this.daemon.origin}/api/v1/keys/${encodeURIComponent(key.id)}`, { method: 'DELETE', signal: AbortSignal.timeout(CALL_DEADLINE_MS) })
    assert.equal(res.status, 200, `revoking the caller’s key answered ${res.status} ${await res.text()}`)
  }
}

type Waiter = { match: (e: ReceivedEvent) => boolean; resolve: (e: ReceivedEvent) => void }

/** The Server-Sent Events of one in-process response, read into a list (the event log of checks.md). */
export class StreamedEvents {
  readonly events: ReceivedEvent[] = []
  readonly status: number
  private readonly waiters = new Set<Waiter>()

  constructor(
    response: Response,
    private readonly abort: AbortController,
  ) {
    this.status = response.status
    if (response.ok && response.body) {
      this.pump(response.body.getReader()).catch((error: unknown) => {
        if (!abort.signal.aborted) throw error
      })
    }
  }

  forJob(jobId: string, name = 'mgen.job'): ReceivedEvent[] {
    return this.events.filter((e) => e.event === name && (e.data.id === jobId || e.data.job === jobId))
  }

  /** The first event `match` accepts, received or still to come, or a failure at `deadlineMs`. */
  waitFor(match: (e: ReceivedEvent) => boolean, what: string, deadlineMs = 15_000): Promise<ReceivedEvent> {
    const seen = this.events.find(match)
    if (seen) return Promise.resolve(seen)
    return new Promise<ReceivedEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(waiter)
        reject(new Error(`no event for "${what}" within ${deadlineMs} ms; received: [${this.events.map((e) => e.event).join(', ')}]`))
      }, deadlineMs)
      const waiter: Waiter = {
        match,
        resolve: (e) => {
          clearTimeout(timer)
          resolve(e)
        },
      }
      this.waiters.add(waiter)
    })
  }

  close(): void {
    this.abort.abort()
  }

  private async pump(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      for (let split = buffer.indexOf('\n\n'); split >= 0; split = buffer.indexOf('\n\n')) {
        this.take(buffer.slice(0, split))
        buffer = buffer.slice(split + 2)
      }
    }
  }

  private take(block: string): void {
    const lines = block.split('\n')
    const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim() ?? 'message'
    const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart())
    if (data.length === 0) return
    const received: ReceivedEvent = { event, data: parseEventData(data.join('\n')), at: Date.now() }
    this.events.push(received)
    for (const waiter of this.waiters) {
      if (!waiter.match(received)) continue
      this.waiters.delete(waiter)
      waiter.resolve(received)
    }
  }
}

/** A JSON object answer, or `{ raw }` when the answer is not JSON. */
export function parseBody(text: string): Record<string, unknown> {
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch (error) {
    if (error instanceof SyntaxError) return { raw: text.slice(0, 200) }
    throw error
  }
}

function parseEventData(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { value: parsed }
  } catch (error) {
    if (error instanceof SyntaxError) return { raw: text }
    throw error
  }
}

/** Turns Turbo Link on (it ships behind `daemon.experimental.turboLink`). */
export function enableTurboLink(config: unknown): void {
  ;(config as { daemon: { experimental: { turboLink: boolean } } }).daemon.experimental.turboLink = true
}

/** Mints a link token through POST /api/v1/links/mint as the owner on loopback; answers its key ID and raw token. */
export async function mintLinkToken(origin: string, name: string, capabilities: readonly string[], preset?: string): Promise<{ keyId: string; token: string }> {
  const res = await fetch(`${origin}/api/v1/links/mint`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, capabilities, preset }),
    signal: AbortSignal.timeout(CALL_DEADLINE_MS),
  })
  const body = (await res.json()) as { keyId?: string; linkString?: string; error?: unknown }
  assert.equal(res.status, 200, `minting link token ${name} answered ${res.status} ${JSON.stringify(body)}`)
  const decoded = decodeLinkString(body.linkString ?? '')
  assert.ok(decoded && body.keyId, `minting link token ${name} gave no link string`)
  return { keyId: body.keyId, token: decoded.token }
}

export interface InboundGrant {
  id: string
  name: string
  capabilities: string[]
}

/** The link grants as GET /api/v1/links/inbound lists them (`link_grants`). */
export async function inboundGrants(origin: string): Promise<InboundGrant[]> {
  const res = await fetch(`${origin}/api/v1/links/inbound`, { signal: AbortSignal.timeout(CALL_DEADLINE_MS) })
  assert.equal(res.status, 200, `reading link grants answered ${res.status}`)
  return ((await res.json()) as { inbound: InboundGrant[] }).inbound
}

/** Writes `config` as `<dataDir>/config.json` before any boot reads it (a configuration of an earlier release). */
export function writeConfigBeforeBoot(dataDir: string, config: Record<string, unknown>): void {
  writeFileAtomicSync(join(dataDir, 'config.json'), JSON.stringify(config, null, 2))
}

/** Boots the daemon on an existing data directory, inert like test-support/test-daemon.ts, with the media boot seam. */
export function bootFromConfigDir(dataDir: string, media: MediaSeam): Promise<MediaDaemon> {
  return bootOnDataDir(dataDir, media)
}
