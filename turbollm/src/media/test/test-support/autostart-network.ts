// "A non-local address routed by the harness to a silent port" (checks.md, flow:mgen-remote-unreachable), without
// leaving the machine: while installed, every TCP connect this process makes to a host that is not loopback fails at
// once with EHOSTUNREACH, and is recorded. Loopback connects (the test daemon, the test's own client) are untouched.
// `restore` puts the original net.Socket.prototype.connect back; call it in a finally.
import { Socket } from 'node:net'

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|localhost)$/i

export interface BlockedConnect {
  host: string
  port: number
}

export interface NonLoopbackBlock {
  readonly attempts: BlockedConnect[]
  restore(): void
}

/** Makes every connect to a non-loopback host fail with EHOSTUNREACH until `restore`. */
export function blockNonLoopbackConnects(): NonLoopbackBlock {
  const original = Socket.prototype.connect
  const attempts: BlockedConnect[] = []
  const patched = function (this: Socket, ...args: unknown[]): Socket {
    const target = connectTarget(args)
    if (target && !LOOPBACK.test(target.host)) {
      attempts.push(target)
      const error = Object.assign(new Error(`connect EHOSTUNREACH ${target.host}:${target.port}`), {
        code: 'EHOSTUNREACH',
        errno: -65,
        syscall: 'connect',
        address: target.host,
        port: target.port,
      })
      process.nextTick(() => this.destroy(error))
      return this
    }
    return (original as (...a: unknown[]) => Socket).apply(this, args)
  }
  Socket.prototype.connect = patched as typeof Socket.prototype.connect
  return {
    attempts,
    restore() {
      Socket.prototype.connect = original
    },
  }
}

/** The host and port of a connect call's arguments: `(options)`, `([options, callback])` or `(port, host)`. */
function connectTarget(args: unknown[]): BlockedConnect | null {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (first && typeof first === 'object') {
    const options = first as { host?: string; port?: number | string; path?: string }
    if (options.path) return null
    return { host: options.host ?? 'localhost', port: Number(options.port) }
  }
  if (typeof first === 'number' || typeof first === 'string') {
    return { host: typeof args[1] === 'string' ? args[1] : 'localhost', port: Number(first) }
  }
  return null
}
