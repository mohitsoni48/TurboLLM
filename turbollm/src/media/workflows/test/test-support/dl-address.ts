// ComfyUI addresses of checks.md flow:mgwf-manual-placement: an address another machine would have (192.168.77.10) and
// this computer's own LAN address, each reached by the daemon as comfy-stub on loopback. The daemon judges locality
// from the address string it stores; the connection itself is routed here at the one boundary every outbound TCP
// connection passes (net.Socket.prototype.connect), so no test reaches a real host.
import net from 'node:net'
import { networkInterfaces } from 'node:os'

export const OTHER_MACHINE = '192.168.77.10'

/** Connections to `host` go to 127.0.0.1 on the same port until the returned function restores the real connect. */
export function routeToLoopback(host: string): () => void {
  const original = net.Socket.prototype.connect
  function connect(this: net.Socket, ...args: unknown[]): net.Socket {
    const first = args[0]
    const options = Array.isArray(first) ? first[0] : first
    if (options !== null && typeof options === 'object' && (options as { host?: unknown }).host === host) {
      ;(options as { host: string }).host = '127.0.0.1'
    }
    return (original as (...a: unknown[]) => net.Socket).apply(this, args)
  }
  net.Socket.prototype.connect = connect as typeof original
  return () => {
    net.Socket.prototype.connect = original
  }
}

/** This computer's first non-loopback IPv4 interface address, or null when it has none. */
export function ownLanAddress(): string | null {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) if (entry.family === 'IPv4' && !entry.internal) return entry.address
  }
  return null
}

/** A stub URL with its host replaced (`http://127.0.0.1:5123` → `http://192.168.77.10:5123`). */
export function sameStubAt(host: string): (stubUrl: string) => string {
  return (stubUrl) => `http://${host}:${new URL(stubUrl).port}`
}
