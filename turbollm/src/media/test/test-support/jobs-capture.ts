// The harness's net-capture, telemetry capture and daemon-log capture (checks.md, Harness) for a daemon booted in
// the test's own process. Each capture patches one process-wide entry point and gives it back with `restore()`,
// which the test calls in `finally` (or `t.after`).
import net from 'node:net'

export interface Connection {
  host: string
  port: number
}

export interface ConnectionCapture {
  readonly connections: Connection[]
  restore(): void
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1'])

/** Records every outbound TCP connection the process opens (undici's fetch connects through net.Socket) and fails
 *  any connection to a non-loopback host at once with EHOSTUNREACH, so no test reaches a real host and an address
 *  such as 192.0.2.1 behaves as a silent remote machine. */
export function captureConnections(): ConnectionCapture {
  const connections: Connection[] = []
  const original = net.Socket.prototype.connect
  function connect(this: net.Socket, ...args: unknown[]): net.Socket {
    const target = connectTarget(args)
    if (target) connections.push(target)
    if (target && !LOOPBACK.has(target.host)) {
      const refusal = Object.assign(new Error(`connect EHOSTUNREACH ${target.host}:${target.port}`), { code: 'EHOSTUNREACH' })
      process.nextTick(() => this.destroy(refusal))
      return this
    }
    return (original as (...a: unknown[]) => net.Socket).apply(this, args)
  }
  net.Socket.prototype.connect = connect as typeof original
  return {
    connections,
    restore() {
      net.Socket.prototype.connect = original
    },
  }
}

function connectTarget(args: unknown[]): Connection | null {
  const [first, second] = args
  const options = Array.isArray(first) ? (first[0] as Record<string, unknown>) : first
  if (options !== null && typeof options === 'object') {
    const { host, port, path } = options as { host?: string; port?: number | string; path?: string }
    if (path !== undefined && port === undefined) return null
    return { host: host ?? 'localhost', port: Number(port) }
  }
  if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))) {
    return { host: typeof second === 'string' ? second : 'localhost', port: Number(first) }
  }
  return null
}

export interface TelemetryCapture {
  /** Every call made to the emitter: method name and its arguments. */
  readonly calls: { method: string; args: unknown[] }[]
  restore(): void
}

/** Records every call to the daemon's telemetry emitter (deps.telemetry), the one boundary every telemetry event
 *  passes, and still lets it run. */
export function captureTelemetry(emitter: object): TelemetryCapture {
  const calls: { method: string; args: unknown[] }[] = []
  const target = emitter as Record<string, unknown>
  const names = Object.getOwnPropertyNames(Object.getPrototypeOf(emitter)).filter(
    (name) => name !== 'constructor' && typeof target[name] === 'function',
  )
  for (const name of names) {
    const method = target[name] as (...args: unknown[]) => unknown
    target[name] = (...args: unknown[]) => {
      calls.push({ method: name, args })
      return method.apply(emitter, args)
    }
  }
  return {
    calls,
    restore() {
      for (const name of names) delete target[name]
    },
  }
}

export interface LogCapture {
  /** Everything written to the console and to stdout and stderr, one entry per write. */
  readonly lines: string[]
  restore(): void
}

type ConsoleMethod = 'log' | 'info' | 'warn' | 'error' | 'debug'
const CONSOLE_METHODS: readonly ConsoleMethod[] = ['log', 'info', 'warn', 'error', 'debug']

/** Records the daemon log (the daemon logs to the console) and passes every write through unchanged. */
export function captureDaemonLog(): LogCapture {
  const lines: string[] = []
  const consoleBefore = new Map(CONSOLE_METHODS.map((name) => [name, console[name]]))
  for (const name of CONSOLE_METHODS) {
    const write = consoleBefore.get(name) as (...args: unknown[]) => void
    console[name] = (...args: unknown[]) => {
      lines.push(args.map((arg) => (typeof arg === 'string' ? arg : safeJson(arg))).join(' '))
      write.apply(console, args)
    }
  }
  const streams = [process.stdout, process.stderr]
  const writesBefore = streams.map((stream) => stream.write)
  streams.forEach((stream, i) => {
    const write = writesBefore[i]
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      lines.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'))
      return (write as (...a: unknown[]) => boolean).call(stream, chunk, ...rest)
    }) as typeof stream.write
  })
  return {
    lines,
    restore() {
      for (const name of CONSOLE_METHODS) console[name] = consoleBefore.get(name) as Console[ConsoleMethod]
      streams.forEach((stream, i) => {
        stream.write = writesBefore[i]
      })
    },
  }
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch (error) {
    if (error instanceof TypeError) return String(value)
    throw error
  }
}

/** Resolves once `condition` holds, checking on every turn of the event loop; fails at `deadlineMs`. Counts an
 *  effect instead of sleeping for a guessed time. */
export async function waitUntil(condition: () => boolean, what: string, deadlineMs = 15_000): Promise<void> {
  const started = Date.now()
  while (!condition()) {
    if (Date.now() - started > deadlineMs) throw new Error(`${what} did not happen within ${deadlineMs} ms`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}
