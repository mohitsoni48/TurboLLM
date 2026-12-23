// A front for the comfy-stub that injects the image engine faults of chat-engine-fixes CHEF-C-060 to CHEF-C-063
// (vector chef_engine_failure): a refused input upload, a prompt left unanswered, a prompt answered with no prompt ID,
// a refused or failing input delete; and the late health answer of CHEF-C-082. Every other request goes to the stub
// unchanged, so the stub keeps recording what reached the engine; with the stub stopped, it is answered 502. Faults apply to the next matching request only unless `sticky` is set.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { type AddressInfo, connect } from 'node:net'
import { pipeline } from 'node:stream/promises'
import type { ComfyStub } from './comfy-stub'

const HOP_BY_HOP = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive'])
/** The longest a forwarded request may wait on the stub, so a stalled stub fails the test instead of holding it. */
const FORWARD_DEADLINE_MS = 30_000

export type EngineFault =
  | { path: '/upload/image'; answer: { status: number; body: unknown } }
  | { path: '/prompt'; answer: { status: number; body: unknown } }
  | { path: '/prompt'; hang: true }
  | { path: '/turbollm/input/delete'; answer: { status: number; body: unknown } }
  /** A health request answered late: held `holdMs`, then answered as ComfyUI not answering (chat-engine-fixes
   *  CHEF-C-082, a probe started before ComfyUI came up and answered after a newer one). */
  | { path: '/system_stats'; holdMs: number; answer: { status: number; body: unknown } }

export class ComfyFaultFront {
  /** Every request the front received: path and method, in order (faulted ones included). */
  readonly seen: { method: string; path: string; faulted: boolean }[] = []
  private readonly faults: EngineFault[] = []
  private readonly hanging = new Set<ServerResponse>()
  /** Event sockets piped to the stub: a server's close waits for them, so stop destroys them. */
  private readonly piped = new Set<{ destroy(): void }>()
  private server: Server | null = null
  port = 0

  constructor(private readonly stub: ComfyStub) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  fault(fault: EngineFault): this {
    this.faults.push(fault)
    return this
  }

  /** Starts listening (on `port` when given, so a restart keeps the address). */
  async start(port = this.port): Promise<this> {
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        res.statusCode = 502
        res.end(String(error))
      })
    })
    server.on('upgrade', (req, socket, head) => {
      // The event socket goes straight to the stub.
      const upstream = new URL(this.stub.url)
      const back = connect(Number(upstream.port), upstream.hostname, () => {
        back.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`)
        back.write(head)
        // Either direction ending in error (or the front stopping) closes both sockets.
        const closeBoth = (): void => {
          back.destroy()
          socket.destroy()
        }
        pipeline(back, socket).catch(closeBoth)
        pipeline(socket, back).catch(closeBoth)
      })
      this.piped.add(back)
      this.piped.add(socket)
      back.on('error', () => socket.destroy())
      socket.on('error', () => back.destroy())
    })
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
    this.port = (server.address() as AddressInfo).port
    this.server = server
    return this
  }

  async stop(): Promise<void> {
    for (const res of this.hanging) res.destroy()
    this.hanging.clear()
    for (const socket of this.piped) socket.destroy()
    this.piped.clear()
    const server = this.server
    this.server = null
    server?.closeAllConnections()
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  /** Waits `ms`, or until the front stops (which destroys the answer). */
  private held(res: ServerResponse, ms: number): Promise<void> {
    this.hanging.add(res)
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms)
      res.on('close', () => {
        clearTimeout(timer)
        resolve()
      })
    }).finally(() => this.hanging.delete(res))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://front').pathname
    const body = await read(req)
    const at = this.faults.findIndex((f) => f.path === path)
    if (at >= 0) {
      const [fault] = this.faults.splice(at, 1)
      this.seen.push({ method: req.method ?? 'GET', path, faulted: true })
      if ('hang' in fault) {
        this.hanging.add(res)
        return
      }
      if ('holdMs' in fault) await this.held(res, fault.holdMs)
      if (res.destroyed) return
      res.writeHead(fault.answer.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(fault.answer.body))
      return
    }
    this.seen.push({ method: req.method ?? 'GET', path, faulted: false })
    const forwarded: Record<string, string> = {}
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === 'string' && !HOP_BY_HOP.has(key)) forwarded[key] = value
    }
    const answer = await fetch(`${this.stub.url}${req.url ?? '/'}`, {
      method: req.method,
      headers: forwarded,
      body: body.length > 0 ? body : undefined,
      signal: forwardSignal(res),
    })
    const headers: Record<string, string> = {}
    answer.headers.forEach((value, key) => {
      if (key !== 'content-length' && key !== 'transfer-encoding' && key !== 'connection') headers[key] = value
    })
    res.writeHead(answer.status, headers)
    res.end(Buffer.from(await answer.arrayBuffer()))
  }
}

/** Ends a forwarded request when the caller hangs up or the deadline passes. */
function forwardSignal(res: ServerResponse): AbortSignal {
  const callerGone = new AbortController()
  res.on('close', () => callerGone.abort())
  return AbortSignal.any([callerGone.signal, AbortSignal.timeout(FORWARD_DEADLINE_MS)])
}

function read(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}
