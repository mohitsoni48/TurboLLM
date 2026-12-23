// The link-pair's network proxy (checks.md, Harness: link-pair): an HTTP reverse proxy on a free loopback port that
// stands between the forwarding device F and the media host H. F's link record points at it, so every request F makes
// to H crosses it. The test can cut it (every open connection is destroyed and new ones are refused), restore it, and
// make it drop the answer to one request after H has received it. It doubles as H's request log for the link
// (method, path, arrival time, request key), which is how a test counts what reached H. With an answer script it is the
// host stub of error-surfacing's checks.md (Harness): a scripted request is answered by the proxy with a chosen status
// and body, made unreachable (its connection destroyed), or held until the test releases it and then sent to H.
import { createServer, request as httpRequest, type ClientRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { pipeline } from 'node:stream/promises'

/** One request that reached H through the proxy. */
export interface ProxiedRequest {
  method: string
  path: string
  at: number
  /** The request key it carried (MGEN-C-012, MGEN-C-107), from a header or the JSON or multipart body. */
  requestKey: string | null
  /** The answer H gave, or null while it is pending or when the proxy dropped it. */
  status: number | null
  dropped: boolean
  /** When the answer reached F (or the connection was destroyed), or null while it is pending. */
  endedAt: number | null
}

/** How the host stub answers one request: a status and JSON body from the proxy, no answer (the connection is
 *  destroyed, so F sees the host unreachable), or, once `hold` settles, `answer` (H's own answer when absent). */
export type ImmediateAnswer = { status: number; body?: unknown } | { unreachable: true }
export type ScriptedAnswer = ImmediateAnswer | { hold: Promise<void>; answer?: ImmediateAnswer }

/** The host stub's script: the answer for a request, or undefined to send it to H at once. */
export type AnswerScript = (request: { method: string; path: string; query: URLSearchParams }) => ScriptedAnswer | undefined

export interface AnswerDrop {
  method: string
  /** The exact request path (without the query). */
  path: string
}

type RequestWaiter = { match: (r: ProxiedRequest) => boolean; resolve: () => void; timer: NodeJS.Timeout }

export class LinkProxy {
  readonly requests: ProxiedRequest[] = []
  /** Stream ends other than a normal close, kept so a test can see them (a cut ends streams on purpose). */
  readonly streamEnds: string[] = []
  private readonly sockets = new Set<Socket>()
  private readonly upstream = new Set<ClientRequest>()
  private readonly drops: AnswerDrop[] = []
  private readonly waiters = new Set<RequestWaiter>()
  private isCut = false
  private port = 0
  private answerScript: AnswerScript | null = null

  private constructor(
    private readonly target: URL,
    private readonly server: Server,
  ) {}

  /** Starts a proxy in front of `targetOrigin` (H's `http://127.0.0.1:<port>`). */
  static async start(targetOrigin: string): Promise<LinkProxy> {
    const server = createServer()
    const proxy = new LinkProxy(new URL(targetOrigin), server)
    server.on('connection', (socket) => proxy.admit(socket))
    server.on('request', (req, res) => {
      proxy.forward(req, res).catch((error: unknown) => {
        proxy.noteStreamEnd(error)
        req.socket.destroy()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    proxy.port = (server.address() as AddressInfo).port
    return proxy
  }

  /** The base URL F's link record uses. */
  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  /** The link drops: every open connection (and every request in flight to H) is destroyed, and new ones are refused
   *  until `restore`. */
  cut(): void {
    this.isCut = true
    for (const socket of this.sockets) socket.destroy()
    for (const req of this.upstream) req.destroy()
  }

  restore(): void {
    this.isCut = false
  }

  /** The next request with this method and path is sent to H and answered there, but its answer never reaches F: the
   *  connection to F is destroyed instead (a dropped answer, checks.md flow:mgen-forward-retry-idempotent). */
  dropNextAnswer(drop: AnswerDrop): void {
    this.drops.push(drop)
  }

  /** Answers the requests `script` names as it says, from now on (null: every request goes to H again). */
  script(script: AnswerScript | null): void {
    this.answerScript = script
  }

  /** Requests to one path (exact), optionally of one method. */
  requestsTo(path: string, method?: string): ProxiedRequest[] {
    return this.requests.filter((r) => r.path === path && (method === undefined || r.method === method))
  }

  /** Resolves once `count` recorded requests satisfy `match`, or fails at the deadline naming `what`. */
  waitForRequests(match: (r: ProxiedRequest) => boolean, count: number, what: string, deadlineMs = 30_000): Promise<void> {
    if (this.requests.filter(match).length >= count) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const waiter: RequestWaiter = {
        match: () => this.requests.filter(match).length >= count,
        resolve: () => {
          clearTimeout(waiter.timer)
          resolve()
        },
        timer: setTimeout(() => {
          this.waiters.delete(waiter)
          const seen = this.requests.map((r) => `${r.method} ${r.path}`).join(', ')
          reject(new Error(`proxy: no ${count} x "${what}" within ${deadlineMs} ms; H received: [${seen}]`))
        }, deadlineMs),
      }
      this.waiters.add(waiter)
    })
  }

  /** Cuts every connection and drops every pending wait (a test that already failed stops waiting with it). */
  async stop(): Promise<void> {
    for (const waiter of this.waiters) clearTimeout(waiter.timer)
    this.waiters.clear()
    this.cut()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  private admit(socket: Socket): void {
    if (this.isCut) {
      socket.destroy()
      return
    }
    this.sockets.add(socket)
    socket.on('close', () => this.sockets.delete(socket))
  }

  private async forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req)
    const url = new URL(req.url ?? '/', 'http://proxy')
    const entry: ProxiedRequest = {
      method: req.method ?? 'GET',
      path: url.pathname,
      at: Date.now(),
      requestKey: requestKeyOf(req, body),
      status: null,
      dropped: false,
      endedAt: null,
    }
    this.record(entry)
    let scripted = this.answerScript?.({ method: entry.method, path: entry.path, query: url.searchParams })
    if (scripted && 'hold' in scripted) {
      await scripted.hold
      scripted = scripted.answer
    }
    if (scripted && 'unreachable' in scripted) {
      entry.dropped = true
      entry.endedAt = Date.now()
      req.socket.destroy()
      return
    }
    if (scripted && 'status' in scripted) {
      entry.status = scripted.status
      const body = scripted.status === 204 ? '' : JSON.stringify(scripted.body ?? {})
      res.writeHead(scripted.status, scripted.status === 204 ? {} : { 'content-type': 'application/json' })
      res.end(body, () => {
        entry.endedAt = Date.now()
      })
      return
    }
    const drop = this.takeDrop(entry)
    const upstream = httpRequest({
      host: this.target.hostname,
      port: this.target.port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: this.target.host },
    })
    this.upstream.add(upstream)
    upstream.on('close', () => this.upstream.delete(upstream))
    const answer = new Promise<IncomingMessage>((resolve, reject) => {
      upstream.on('response', resolve)
      upstream.on('error', reject)
    })
    upstream.end(body)
    const hostAnswer = await answer
    entry.status = hostAnswer.statusCode ?? 0
    if (drop) {
      entry.dropped = true
      entry.endedAt = Date.now()
      hostAnswer.resume()
      req.socket.destroy()
      return
    }
    res.writeHead(hostAnswer.statusCode ?? 502, hostAnswer.headers)
    res.flushHeaders()
    await pipeline(hostAnswer, res)
    entry.endedAt = Date.now()
  }

  private takeDrop(entry: ProxiedRequest): boolean {
    const index = this.drops.findIndex((d) => d.method === entry.method && d.path === entry.path)
    if (index < 0) return false
    this.drops.splice(index, 1)
    return true
  }

  private record(entry: ProxiedRequest): void {
    this.requests.push(entry)
    for (const waiter of this.waiters) {
      if (!waiter.match(entry)) continue
      this.waiters.delete(waiter)
      waiter.resolve()
    }
  }

  private noteStreamEnd(error: unknown): void {
    this.streamEnds.push(error instanceof Error ? `${(error as NodeJS.ErrnoException).code ?? error.name}: ${error.message}` : String(error))
  }
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/** The request key of a submission or registration: an `Idempotency-Key` or `X-Request-Key` header, or a
 *  `request_key` field in the JSON body or in a JSON part of a multipart body. */
function requestKeyOf(req: IncomingMessage, body: Buffer): string | null {
  const header = req.headers['idempotency-key'] ?? req.headers['x-request-key']
  if (typeof header === 'string' && header) return header
  const match = /"request_key"\s*:\s*"([^"]+)"/.exec(body.toString('latin1'))
  return match ? match[1] : null
}
