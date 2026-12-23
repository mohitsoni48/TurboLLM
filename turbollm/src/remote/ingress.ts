// The dedicated loopback ingress listener (ADR-422, spec 30 §2.1). Every remote-access
// provider's local leg connects here, which is what makes auth.ts's isTunneled a property of
// the socket rather than of a forgeable header. It is NOT only providers: any process on this
// box, or a DNS-rebinding page, can connect to it as well. So arriving here only ever makes a
// request stricter (tunneled, never local) and proves nothing about who sent it or its headers
// (see identity.ts).
//
// Bound to 127.0.0.1 explicitly, never 0.0.0.0: this port is reachable only from this box.
// Exposing it on the LAN would create a second, unauthenticated-looking door into the same app.
import { serve } from '@hono/node-server'
import type { Hono } from 'hono'
import { holdPort } from '../util/server-ports'
import type { RemoteIngress } from './ingress-types'

type Server = ReturnType<typeof serve>

export class IngressListener implements RemoteIngress {
  private _server: Server | null = null
  private port: number | undefined
  private releasePort: () => void = () => {}

  /** `onStop` runs each time a bound listener is stopped, once its connections are closed: the requests that came
   *  through it can no longer be answered, and work that outlives its request (a chat turn) is stopped there
   *  (RemoteAccessManager passes auth.ts endTunneledTurns). */
  constructor(private readonly onStop?: () => void) {}

  ingressPort(): number | undefined {
    return this.port
  }

  /** The underlying Node HTTP(2) server bound by `start()`, or `null` before `start()` has
   *  resolved and after `stop()`. Exists so a caller can attach additional raw-socket
   *  behavior — namely the Code terminal's WebSocket `'upgrade'` handler — to the same
   *  server that a tunnel provider's local leg now targets (ADR-422). Without this, a
   *  provider pointed at the ingress port reaches a server with zero `'upgrade'` listeners,
   *  and any WebSocket handshake arriving through it gets its socket destroyed. */
  get server(): Server | null {
    return this._server
  }

  /** Bind the ingress listener, resolving with the port actually bound. Idempotent:
   *  replaces any prior listener first, so a provider or port change is safe to re-apply.
   *  Rejects (leaving nothing bound) if the port is unavailable — spec 30 §2.1 requires a
   *  precise failure here rather than a silent fallback to a random port, since a surprise
   *  port would silently break isTunneled's whole premise. */
  async start(app: Hono, port: number): Promise<number> {
    await this.stop()
    return new Promise<number>((resolve, reject) => {
      let settled = false
      const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, (info) => {
        if (settled) return
        settled = true
        this._server = s
        this.port = info.port
        this.releasePort = holdPort(info.port)
        resolve(info.port)
      })
      ;(s as unknown as { on?: (ev: 'error', cb: (e: Error) => void) => void }).on?.('error', (e) => {
        if (settled) return
        settled = true
        this._server = null
        this.port = undefined
        reject(e)
      })
    })
  }

  async stop(): Promise<void> {
    const s = this._server
    if (!s) return
    this._server = null
    this.port = undefined
    this.releasePort()
    await new Promise<void>((resolve) => {
      try {
        ;(s as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
      } catch {
        /* best-effort */
      }
      this.onStop?.()
      s.close(() => resolve())
      setTimeout(resolve, 3_000).unref() // never hang a shutdown on a stuck stream
    })
  }
}
