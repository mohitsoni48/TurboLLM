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

/** The console method a write came through, or `write` for a direct write to the stream. */
export type LogLevel = 'log' | 'info' | 'debug' | 'warn' | 'error' | 'write'

/** One write to stdout or stderr: the console writes through them, so a console call is one entry too. */
export interface LogEntry {
  stream: 'stdout' | 'stderr'
  /** The console method that made the write (error-surfacing ERRS-W-001.3, ERRS-SF-10), or `write` for a direct one. */
  level: LogLevel
  /** The chunk as UTF-8, without one trailing line end. */
  text: string
  /** `Date.now()` when the write was made. */
  at: number
}

export interface LogCapture {
  /** Everything written to stdout and stderr while capturing, one entry per write, in order. */
  readonly entries: LogEntry[]
  /** The entries' texts. */
  readonly lines: string[]
  restore(): void
}

const CONSOLE_LEVELS = ['log', 'info', 'debug', 'warn', 'error'] as const

/** Records the daemon log and passes every write through unchanged. The two streams' writes are wrapped: the console
 *  writes through them, so each console call is seen once (test-support TSUP-C-034). The console methods are wrapped
 *  only to note which one is writing, so each entry carries its level (error-surfacing ERRS-W-001.3); they still
 *  write through the streams, and every wrapper is put back by `restore()`. */
export function captureDaemonLog(): LogCapture {
  const entries: LogEntry[] = []
  const lines: string[] = []
  const levelsWriting: LogLevel[] = []
  const streams = [
    { name: 'stdout' as const, stream: process.stdout },
    { name: 'stderr' as const, stream: process.stderr },
  ]
  const writesBefore = streams.map(({ stream }) => stream.write)
  const consoleBefore = CONSOLE_LEVELS.map((level) => console[level])
  streams.forEach(({ name, stream }, i) => {
    const write = writesBefore[i]
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = (typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')).replace(/\n$/, '')
      entries.push({ stream: name, level: levelsWriting.at(-1) ?? 'write', text, at: Date.now() })
      lines.push(text)
      return (write as (...a: unknown[]) => boolean).call(stream, chunk, ...rest)
    }) as typeof stream.write
  })
  CONSOLE_LEVELS.forEach((level, i) => {
    const method = consoleBefore[i]
    console[level] = (...args: unknown[]) => {
      levelsWriting.push(level)
      try {
        method.apply(console, args)
      } finally {
        levelsWriting.pop()
      }
    }
  })
  return {
    entries,
    lines,
    restore() {
      streams.forEach(({ stream }, i) => {
        stream.write = writesBefore[i]
      })
      CONSOLE_LEVELS.forEach((level, i) => {
        console[level] = consoleBefore[i]
      })
    },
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
