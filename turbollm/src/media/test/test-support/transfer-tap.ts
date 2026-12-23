// The net-capture of downloads-safety's forwarded transfers (checks.md, Harness: link-pair and stall link-pair): an
// HTTP proxy on a free loopback port that sits between the forwarding device F and the link pair's LinkProxy, so every
// request F makes to its media host H crosses it (F -> tap -> LinkProxy -> H). It records each request's `Range` and
// `If-Range`, the status H answered and the body bytes relayed to F, and whether F abandoned the read before its end.
// For a media file read (`.../media/<id>/file`) it can follow a plan the test sets: hold H's answer before its headers,
// hold the body after a byte count, pause it, or pace it chunk by chunk as the test allows more bytes. With
// `stripRange` it drops `Range` and `If-Range` from media file reads, so H answers the whole file 200 as a media host
// of a version before byte ranges does (the older host of DLSF-C-050.5; DLSF-SF-12).
import { once } from 'node:events'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { pipeline } from 'node:stream/promises'

/** One request F sent to H through the tap. */
export interface TappedRequest {
  method: string
  path: string
  /** The `Range` and `If-Range` F sent (before any stripping), or null when absent. */
  range: string | null
  ifRange: string | null
  /** H's answer status, or null while none arrived. */
  status: number | null
  /** Body bytes the tap handed on to F. */
  bytesRelayed: number
  /** F closed its side before the tap relayed H's whole answer: F abandoned (aborted) the host read. */
  abandonedByForwarder: boolean
  /** The whole answer was relayed to F. */
  completed: boolean
  /** Why the relay failed (H refused the connection, either side reset), or null. */
  failure: string | null
}

const MEDIA_FILE_READ = /\/media\/[^/]+\/file$/

interface Exchange {
  target: URL
  req: IncomingMessage
  res: ServerResponse
  headers: Record<string, string | string[] | undefined>
  entry: TappedRequest
  plan: FileReadPlan
  signal: AbortSignal
}

/** How the tap relays one media file read; `allowUpTo` and the releases move it on. */
export class FileReadPlan {
  entry: TappedRequest | null = null
  private headersHeld: boolean
  private allowance: number
  private readonly wakers = new Set<() => void>()
  private readonly boundWaiters = new Set<(entry: TappedRequest) => void>()

  private constructor(headersHeld: boolean, allowance: number) {
    this.headersHeld = headersHeld
    this.allowance = allowance
  }

  static passThrough(): FileReadPlan {
    return new FileReadPlan(false, Number.POSITIVE_INFINITY)
  }

  /** H's answer is held before its status and headers reach F. */
  static holdAnswer(): FileReadPlan {
    return new FileReadPlan(true, Number.POSITIVE_INFINITY)
  }

  /** The first `bytes` of the body reach F, then the body is held. */
  static holdBodyAfter(bytes: number): FileReadPlan {
    return new FileReadPlan(false, bytes)
  }

  /** The body is relayed up to byte `bytes` (counted from the answer's first body byte), then held again. */
  allowUpTo(bytes: number): void {
    this.allowance = Math.max(this.allowance, bytes)
    this.wake()
  }

  /** Everything held is let through. */
  release(): void {
    this.headersHeld = false
    this.allowance = Number.POSITIVE_INFINITY
    this.wake()
  }

  /** Whether the relay has stopped at the plan's hold (headers held, or every allowed byte relayed). */
  isHeld(): boolean {
    return this.entry !== null && (this.headersHeld ? this.entry.status !== null : this.entry.bytesRelayed >= this.allowance)
  }

  /** Resolves with the tapped request once F's media file read reaches the tap. */
  bound(): Promise<TappedRequest> {
    if (this.entry) return Promise.resolve(this.entry)
    return new Promise((resolve) => this.boundWaiters.add(resolve))
  }

  bind(entry: TappedRequest): void {
    this.entry = entry
    for (const resolve of this.boundWaiters) resolve(entry)
    this.boundWaiters.clear()
  }

  async untilHeadersAllowed(signal: AbortSignal): Promise<void> {
    while (this.headersHeld) await this.sleep(signal)
  }

  /** Waits until at least one more byte past `relayed` may go; answers how many. */
  async room(relayed: number, signal: AbortSignal): Promise<number> {
    while (this.allowance <= relayed) await this.sleep(signal)
    return this.allowance - relayed
  }

  private sleep(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    return new Promise<void>((resolve, reject) => {
      const stop = () => {
        this.wakers.delete(wake)
        reject(signal.reason)
      }
      const wake = () => {
        signal.removeEventListener('abort', stop)
        resolve()
      }
      this.wakers.add(wake)
      signal.addEventListener('abort', stop, { once: true })
    })
  }

  private wake(): void {
    const wakers = [...this.wakers]
    this.wakers.clear()
    for (const wake of wakers) wake()
  }
}

export class TransferTap {
  readonly requests: TappedRequest[] = []
  /** Drop `Range` and `If-Range` from media file reads: H then answers as a host that does not honour ranges. */
  stripRange = false
  private readonly plans: FileReadPlan[] = []
  private readonly sockets = new Set<Socket>()
  private readonly live = new Set<AbortController>()
  private target: URL | null = null
  private port = 0

  private constructor(private readonly server: Server) {}

  static async start(): Promise<TransferTap> {
    const server = createServer()
    const tap = new TransferTap(server)
    server.on('connection', (socket) => {
      tap.sockets.add(socket)
      socket.on('close', () => tap.sockets.delete(socket))
    })
    server.on('request', (req, res) => {
      tap.relay(req, res).catch(() => res.destroy())
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    tap.port = (server.address() as AddressInfo).port
    return tap
  }

  /** Sends what reaches the tap on to `baseUrl`, and answers the tap's own URL to use in its place. */
  interpose(baseUrl: string): string {
    this.target = new URL(baseUrl)
    return `http://127.0.0.1:${this.port}`
  }

  /** The next media file read that reaches the tap is relayed by `plan` (plans bind in the order they are given). */
  planNextFileRead(plan: FileReadPlan): FileReadPlan {
    this.plans.push(plan)
    return plan
  }

  /** Every media file read F sent to H, in arrival order. */
  fileReads(): TappedRequest[] {
    return this.requests.filter((r) => MEDIA_FILE_READ.test(r.path))
  }

  async stop(): Promise<void> {
    for (const controller of this.live) controller.abort(new Error('the tap stopped'))
    for (const socket of this.sockets) socket.destroy()
    this.server.close()
    await once(this.server, 'close')
  }

  private async relay(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const target = this.target
    if (!target) throw new Error('the tap was not interposed on a link')
    const path = new URL(req.url ?? '/', 'http://tap').pathname
    const entry: TappedRequest = { method: req.method ?? 'GET', path, range: header(req, 'range'), ifRange: header(req, 'if-range'), status: null, bytesRelayed: 0, abandonedByForwarder: false, completed: false, failure: null }
    this.requests.push(entry)
    const isFileRead = MEDIA_FILE_READ.test(path)
    const plan = isFileRead ? (this.plans.shift() ?? FileReadPlan.passThrough()) : FileReadPlan.passThrough()
    plan.bind(entry)
    const controller = new AbortController()
    this.live.add(controller)
    res.on('close', () => {
      if (!entry.completed) {
        entry.abandonedByForwarder = true
        controller.abort(new Error('F closed the read'))
      }
      this.live.delete(controller)
    })
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: target.host }
    if (isFileRead && this.stripRange) {
      delete headers.range
      delete headers['if-range']
    }
    try {
      await this.exchange({ target, req, res, headers, entry, plan, signal: controller.signal })
    } catch (error) {
      entry.failure = error instanceof Error ? `${(error as NodeJS.ErrnoException).code ?? error.name}: ${error.message}` : String(error)
      throw error
    }
  }

  private async exchange(x: Exchange): Promise<void> {
    const upstream = httpRequest({ host: x.target.hostname, port: x.target.port, method: x.req.method, path: x.req.url, headers: x.headers, signal: x.signal })
    const answer = once(upstream, 'response', { signal: x.signal }) as Promise<[IncomingMessage]>
    const [, [hostAnswer]] = await Promise.all([pipeline(x.req, upstream), answer])
    x.entry.status = hostAnswer.statusCode ?? 0
    await x.plan.untilHeadersAllowed(x.signal)
    x.res.writeHead(x.entry.status, hostAnswer.headers)
    x.res.flushHeaders()
    await this.relayBody(hostAnswer, x.res, x.entry, x.plan, x.signal)
  }

  private async relayBody(hostAnswer: IncomingMessage, res: ServerResponse, entry: TappedRequest, plan: FileReadPlan, signal: AbortSignal): Promise<void> {
    for await (const chunk of hostAnswer as AsyncIterable<Buffer>) {
      let offset = 0
      while (offset < chunk.length) {
        const room = await plan.room(entry.bytesRelayed, signal)
        const piece = chunk.subarray(offset, offset + Math.min(room, chunk.length - offset))
        entry.bytesRelayed += piece.length
        offset += piece.length
        if (!res.write(piece)) await Promise.race([once(res, 'drain'), once(res, 'close')])
      }
    }
    entry.completed = true
    res.end()
  }
}

function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name]
  return typeof value === 'string' ? value : null
}
