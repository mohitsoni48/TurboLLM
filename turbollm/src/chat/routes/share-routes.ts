// The share group (F-023): the LAN-accessible read-only link to a chat.
import type { Hono } from 'hono'
import type { Deps } from '../../deps'
import { getAdvertisedHost, getLanIp } from '../../net'
import { conversationNotFound } from './chat-route-support'

export function registerShareRoutes(app: Hono, d: Deps): void {
  app.get('/api/v1/conversations/:id/share-url', (c) => {
    const convId = c.req.param('id')
    if (!d.db.getConversation(convId)) return conversationNotFound(c)
    // The port really bound, not daemon.port: `--port`/`--addr` (the Android app's 7000) win over config.
    const share = getShareTarget(d.bindPort ?? d.store.snapshot().daemon.port)
    return c.json({ url: `http://${share.host}:${share.port}/chat/${convId}`, onlyLocal: share.onlyLocal })
  })
}

/** Host and port to advertise in a share URL, and whether that URL is loopback-only (which the UI surfaces as "this
 *  link only works on this machine"). The operator's `TURBOLLM_ADVERTISED_HOST` override wins over LAN detection:
 *  inside a container, getLanIp() is the bridge address, unreachable from the phone the link is for. An override is
 *  never loopback-only, and may name its own (published) port. */
function getShareTarget(defaultPort: number): { host: string; port: number; onlyLocal: boolean } {
  const advertised = getAdvertisedHost()
  if (advertised) return { host: advertised.host, port: advertised.port ?? defaultPort, onlyLocal: false }
  const host = getLanIp() ?? '127.0.0.1'
  return { host, port: defaultPort, onlyLocal: host === '127.0.0.1' }
}
