// The controlled browser's forward proxy, served by the daemon's own listener, so that no new port is opened.
//
// SECURITY. Every connection the browser makes comes through here (HTTP as an absolute-URI request; HTTPS and
// WebSockets as CONNECT), and this is the one place that keeps it away from TurboLLM:
//  - It exists only while a controlled browser has been launched (open()), and serves only loopback callers that
//    present that launch's secret.
//  - The daemon resolves the target itself and connects to the addresses it checked, so a name cannot point
//    somewhere else between the check and the connection.
//  - A published TurboLLM address, or one of TurboLLM's ports on this machine under any name, is refused.
// Nothing is logged: an address is run content.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns'
import { type IncomingMessage, request as httpRequest, type Server, type ServerResponse } from 'node:http'
import { connect, isIP, type LookupFunction, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { bareHost, isLoopbackAddress, isPublishedHost, isTurboLlmAddress, type OwnAddressList } from './net-address'
import { isLocalGatewayHost, isLocalWebSocketOrigin, readLocalConnectPrelude } from './websocket-origin'

export interface GatewayTargets {
  ownAddresses: () => OwnAddressList
  resolver: (host: string) => Promise<string[]>
  /** The address dialled for a checked one. Tests only: made-up public names must not reach the real internet. */
  dial?: (address: string) => string
}

export interface GatewayAccess {
  /** Where the browser reaches the proxy. */
  server: string
  username: string
  password: string
  close(): void
}

const USERNAME = 'turbollm-computer'
const REALM = 'TurboLLM Computer'
/** Headers that are between the browser and this proxy, or about one connection only. */
const HOP_HEADERS = ['proxy-authorization', 'proxy-connection', 'connection', 'keep-alive', 'te', 'trailer']

export async function resolveHost(host: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    dnsLookup(host, { all: true }, (error, found) => (error ? reject(error) : resolve(found.map((a) => a.address))))
  })
}

const PIN_MS = 60_000
const PIN_LIMIT = 2_000

/** A name keeps its answer while it is in use, so that what was judged is what is connected to: a name that changes
 *  its answer between the check and the connection changes nothing. A failure is kept the same way. */
export function pinnedResolver(
  resolver: (host: string) => Promise<string[]>,
  now: () => number = Date.now,
): (host: string) => Promise<string[]> {
  const pins = new Map<string, { answer: Promise<string[]>; used: number }>()
  return (host) => {
    const known = pins.get(host)
    const pin = known && now() - known.used < PIN_MS ? known : { answer: resolver(host), used: 0 }
    pin.used = now()
    // Put back at the end, so that the one dropped is the one longest unused.
    pins.delete(host)
    pins.set(host, pin)
    const [oldest] = pins.keys()
    if (pins.size > PIN_LIMIT) pins.delete(oldest)
    return pin.answer
  }
}

interface Route {
  host: string
  port: number
  lookup: LookupFunction
  local: boolean
  own: OwnAddressList
}

/** Connects only to the addresses that were checked. */
function pinned(addresses: readonly string[]): LookupFunction {
  const entries = addresses.map((address) => ({ address, family: isIP(address) }))
  return (_host, options, callback) => {
    const answer = callback as (error: Error | null, address: unknown, family?: number) => void
    if (options.all) answer(null, entries)
    else answer(null, entries[0].address, entries[0].family)
  }
}

const fromThisMachine = (socket: Socket) => isLoopbackAddress(socket.remoteAddress ?? '')

/** A site's answer passed back. This runs in an event of the request, where a throw would end the daemon, and a
 *  site can send what the response refuses to carry: a status below 100, a trailer without chunks. */
function relay(reply: IncomingMessage, res: ServerResponse): void {
  reply.on('error', () => res.destroy())
  try {
    res.writeHead(reply.statusCode ?? 502, reply.headers)
    reply.pipe(res)
  } catch {
    reply.destroy()
    res.destroy()
  }
}

export class BrowserGateway {
  private secret: string | null = null
  private readonly tunnels = new Set<Duplex>()

  constructor(private readonly targets: GatewayTargets, private readonly appPort: () => number) {}

  /** A new launch: its own secret, and the earlier one stops working. */
  open(): GatewayAccess {
    const password = randomBytes(32).toString('base64url')
    this.secret = password
    return {
      server: `http://127.0.0.1:${this.appPort()}`,
      username: USERNAME,
      password,
      close: () => { if (this.secret === password) this.close() },
    }
  }

  close(): void {
    this.secret = null
    for (const tunnel of this.tunnels) tunnel.destroy()
    this.tunnels.clear()
  }

  /** Puts the proxy in front of the app on `server`. Everything that is not a proxy request reaches the app as before. */
  attach(server: Server): void {
    const appListeners = server.listeners('request') as ((req: IncomingMessage, res: ServerResponse) => void)[]
    server.removeAllListeners('request')
    server.on('request', (req: IncomingMessage, res: ServerResponse) => {
      // Nothing a site or the browser sends may end the daemon: a request that cannot be handled is dropped.
      if (this.isProxyRequest(req)) this.forward(req, res).catch(() => res.destroy())
      else for (const listener of appListeners) listener.call(server, req, res)
    })
    server.on('connect', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      this.tunnel(req, socket, head).catch(() => socket.destroy())
    })
  }

  private isProxyRequest(req: IncomingMessage): boolean {
    return this.secret !== null && /^http:\/\//i.test(req.url ?? '') && fromThisMachine(req.socket)
  }

  private authorized(req: IncomingMessage): boolean {
    if (this.secret === null) return false
    const expected = Buffer.from(`Basic ${Buffer.from(`${USERNAME}:${this.secret}`).toString('base64')}`)
    const presented = Buffer.from(req.headers['proxy-authorization'] ?? '')
    return presented.length === expected.length && timingSafeEqual(presented, expected)
  }

  /** The vetted way to `host:port`, or the status that says why there is none. */
  private async route(host: string, port: number): Promise<Route | 403 | 502> {
    const own = this.targets.ownAddresses()
    const name = bareHost(host)
    if (!name || !Number.isInteger(port) || port < 1 || port > 65535) return 403
    if (isPublishedHost(name, own)) return 403
    const addresses = isIP(name) ? [name] : await this.targets.resolver(name).catch(() => [])
    // Judged before "did it resolve": a TurboLLM address stays refused whatever DNS says.
    if (isTurboLlmAddress(name, port, own, addresses)) return 403
    if (addresses.length === 0 || addresses.some((address) => !isIP(address))) return 502
    return {
      host: name, port, own, lookup: pinned(this.targets.dial ? addresses.map(this.targets.dial) : addresses),
      local: isLocalGatewayHost(name, own) || addresses.some((address) => isLocalGatewayHost(address, own)),
    }
  }

  private async forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorized(req)) {
      res.writeHead(407, { 'Proxy-Authenticate': `Basic realm="${REALM}"`, 'Content-Length': '0' }).end()
      return
    }
    const url = URL.parse(req.url ?? '')
    const route = url ? await this.route(url.hostname, Number(url.port || 80)) : 403
    if (!url || typeof route === 'number') {
      res.writeHead(typeof route === 'number' ? route : 403, { 'Content-Length': '0' }).end()
      return
    }
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: url.host }
    for (const name of HOP_HEADERS) delete headers[name]
    const upstream = httpRequest(
      { host: route.host, port: route.port, lookup: route.lookup, method: req.method, path: `${url.pathname}${url.search}`, headers },
      (reply) => relay(reply, res),
    )
    // The proxy speaks plain HTTP only here: a site that switches protocols is hung up on.
    upstream.on('upgrade', (_reply, socket) => {
      socket.destroy()
      res.destroy()
    })
    upstream.on('error', () => {
      if (res.headersSent) res.destroy()
      else res.writeHead(502, { 'Content-Length': '0' }).end()
    })
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  }

  private async tunnel(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on('error', () => socket.destroy())
    const refuse = (status: string, extra = '') => socket.end(`HTTP/1.1 ${status}\r\n${extra}Content-Length: 0\r\n\r\n`)
    // Without a launched browser, or from another machine, CONNECT is refused as it always was: by hanging up.
    const launchSecret = this.secret
    if (launchSecret === null || !fromThisMachine(req.socket)) return void socket.destroy()
    if (!this.authorized(req)) return void refuse('407 Proxy Authentication Required', `Proxy-Authenticate: Basic realm="${REALM}"\r\n`)
    const target = URL.parse(`http://${req.url ?? ''}`)
    const route = target ? await this.route(target.hostname, Number(target.port || 80)) : 403
    if (socket.destroyed || this.secret !== launchSecret) return void socket.destroy()
    if (typeof route === 'number') return void refuse(route === 403 ? '403 Forbidden' : '502 Bad Gateway')

    const established = () => socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    this.tunnels.add(socket)
    socket.once('close', () => { this.tunnels.delete(socket) })
    let first = head
    if (route.local) {
      // A local plaintext upgrade must identify a local origin before the target is dialled. The
      // browser sends its first bytes only once CONNECT is acknowledged. TLS stays opaque here.
      established()
      const prelude = await readLocalConnectPrelude(socket, head)
      if (!prelude || (prelude.kind === 'websocket'
        && !await isLocalWebSocketOrigin(prelude.origin, route.own, this.targets.resolver))) return void socket.destroy()
      if (socket.destroyed || this.secret !== launchSecret) return void socket.destroy()
      first = prelude.bytes
    }
    const upstream = connect({ host: route.host, port: route.port, lookup: route.lookup })
    const end = () => {
      upstream.destroy()
      socket.destroy()
    }
    upstream.on('error', end)
    upstream.on('close', end)
    socket.on('close', end)
    upstream.once('connect', () => {
      if (!route.local) established()
      if (first.length > 0) upstream.write(first)
      socket.pipe(upstream)
      upstream.pipe(socket)
    })
  }
}
