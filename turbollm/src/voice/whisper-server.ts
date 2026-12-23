// One whisper.cpp `whisper-server` process, started when a recording needs transcribing and stopped once it has gone
// unused for a while.
//
// It is not kept up with the daemon: a loaded whisper model holds memory (and VRAM, with the GPU option on) that the
// chat model was fitted around, and most sessions never dictate. The cost is the first transcription after a quiet
// spell, which waits for the model to load; the page asks for a warm-up as recording starts, so the load overlaps the
// speaking.
//
// The server binds 127.0.0.1 on a port the OS picks. It has no authentication and answers any origin, which is why
// nothing but this daemon is ever told that port: the page and API clients reach it through the daemon's own routes.
import type { ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import type { SttGpuBackend, SttGpuMemory } from '../contract/voice'
import { RotatingLogStream, readTail } from '../engines/engine-log'
import { killTetheredTree, spawnTethered } from '../util/tether'
import { holdPort } from '../util/server-ports'
import { whisperServerEnv } from './whisper-binary'

/** What a whisper-server was started with. A different one (another model, the GPU option flipped, another binary)
 *  needs another process: whisper-server takes them on its command line. */
export interface WhisperLaunch {
  binPath: string
  modelPath: string
  gpu: boolean
  /** How many threads whisper computes on; absent leaves it whisper's own choice (four, or fewer on a smaller CPU). */
  threads?: number
  /** Which GPU whisper uses (`-dev`), by ggml's device number; absent leaves it whisper's choice. */
  gpuIndex?: number
}

/** What a whisper-server start said about the device it computes on. */
export interface ParsedDevice {
  kind: 'gpu' | 'cpu'
  /** The adapter's own name when the backend printed one, else ggml's device name; 'CPU' on the CPU. */
  name: string
  backend: SttGpuBackend | null
  memory: SttGpuMemory | null
  /** ggml's number for the device it chose; null on the CPU. */
  index: number | null
  /** Every device whisper listed, with ggml's type (1 a GPU with its own memory, 2 one that shares system memory). */
  devices: { index: number; name: string; type: number }[]
  /** The line the verdict came from, as whisper printed it. */
  line: string
}

export type WhisperState = 'stopped' | 'starting' | 'ready' | 'error'

export interface WhisperServerOptions {
  dataDir: string
  /** Stop the server after this long without a transcription. */
  idleMs?: number
  /** How long a start may take before it is given up on: a multi-gigabyte model read from a slow disk takes a while. */
  startTimeoutMs?: number
  /** Called whenever {@link WhisperServer.state} changes. */
  onChange?: () => void
  /** The log file's name in `<dataDir>/logs`: a second server (the GPU warm-up) keeps its own. */
  logName?: string
  spawn?: typeof spawnTethered
  /** A loopback port nothing listens on; the OS picks one when absent. */
  freePort?: () => Promise<number>
  /** Asked right before each spawn: false refuses the start (a GPU launch an engine start has overtaken). */
  mayStart?: (launch: WhisperLaunch) => boolean
}

const DEFAULT_IDLE_MS = 10 * 60_000
const DEFAULT_START_TIMEOUT_MS = 180_000
const HEALTH_POLL_MS = 150
/** whisper-server gets this long to exit on SIGTERM before it is killed. */
const STOP_GRACE_MS = 3000
const LOG_MAX_BYTES = 5 * 1024 * 1024
/** How much of a starting server's output is kept in memory, to say why a start failed. */
const RECENT_LINES = 40
/** How long a process that has exited is given to hand over the last of its output. */
const LAST_WORDS_MS = 400

export class WhisperStartError extends Error {
  constructor(message: string, readonly logTail: string[]) {
    super(message)
  }
}

/** A start that stop() ended, or that the start gate refused: no failure of whisper's, so nothing to give up on. */
export class WhisperStartCancelled extends WhisperStartError {
  constructor() {
    super('whisper-server was stopped while it was starting.', [])
  }
}

interface Running {
  child: ChildProcess
  launch: WhisperLaunch
  exited: Promise<void>
  /** Its port once /health has answered; null while it is still loading its model. */
  port: number | null
  /** stop() asked it to end: its exit, mid-start included, is not a failure to report. */
  stopping: boolean
  /** What it said about its device, once it has. */
  device: ParsedDevice | null
}

export class WhisperServer {
  private running: Running | null = null
  /** The start in flight, so callers that want the same server share it and the rest wait their turn. */
  private pending: { launch: WhisperLaunch; port: Promise<number> } | null = null
  /** The start waiting for its port, not spawned yet: stop() cancels it. */
  private unspawned: { cancelled: boolean } | null = null
  private current: WhisperState = 'stopped'
  private errorMessage: string | null = null
  private inFlight = 0
  /** The requests the running server is answering now, and those waiting for it to have none. */
  private answering = 0
  private drained: Array<() => void> = []
  private closed = false
  private idleTimer: NodeJS.Timeout | null = null
  private readonly idleMs: number
  private readonly startTimeoutMs: number
  private readonly logPath: string

  constructor(private readonly opts: WhisperServerOptions) {
    this.idleMs = opts.idleMs ?? DEFAULT_IDLE_MS
    this.startTimeoutMs = opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS
    this.logPath = join(opts.dataDir, 'logs', opts.logName ?? 'whisper-server.log')
  }

  state(): WhisperState {
    return this.current
  }

  /** Why the last start failed, until the next one. */
  error(): string | null {
    return this.errorMessage
  }

  /** The launch the running (or starting) server was started with. */
  launch(): WhisperLaunch | null {
    return this.running?.launch ?? null
  }

  /** The device the running (or starting) server said it computes on: its own output is the truth about the backend,
   *  not the build's name (ADR-175). Null before it has said, and once it has stopped. */
  device(): ParsedDevice | null {
    return this.running?.device ?? null
  }

  /** The port of a server running `launch`, starting one (and stopping one started otherwise) as needed. Callers
   *  that want the same launch share one start. */
  async ensure(launch: WhisperLaunch): Promise<number> {
    for (;;) {
      const pending = this.pending
      if (pending) {
        if (sameLaunch(pending.launch, launch)) return pending.port
        await pending.port.catch(() => {}) // another launch is starting: let it settle, then look again
        continue
      }
      const running = this.running
      if (running && running.port !== null && sameLaunch(running.launch, launch)) return running.port
      if (running) {
        // What it is still answering finishes first: a model or option changed in Settings must not end a
        // transcription that is under way on the old one.
        if (this.answering > 0) {
          await new Promise<void>((resolve) => this.drained.push(resolve))
          continue
        }
        await this.stop()
        continue
      }
      const port = this.start(launch)
      this.pending = { launch, port }
      const settle = (): void => { if (this.pending?.port === port) this.pending = null }
      port.then(settle, settle)
      return port
    }
  }

  /** Resolves once nothing is being answered: at once when nothing is. */
  async whenIdle(): Promise<void> {
    if (this.answering > 0) await new Promise<void>((resolve) => this.drained.push(resolve))
  }

  /** Run `work` against the server's port, holding the idle stop off until it settles. */
  async use<T>(launch: WhisperLaunch, work: (port: number) => Promise<T>): Promise<T> {
    this.inFlight++
    this.clearIdle()
    try {
      const port = await this.ensure(launch)
      this.answering++
      try {
        return await work(port)
      } finally {
        if (--this.answering === 0) for (const resume of this.drained.splice(0)) resume()
      }
    } finally {
      this.inFlight--
      this.armIdle()
    }
  }

  /** Stop the server, if one is up. Resolves once its process has gone. */
  async stop(): Promise<void> {
    this.clearIdle()
    if (this.unspawned) this.unspawned.cancelled = true
    const running = this.running
    if (!running) return
    this.running = null
    running.stopping = true
    this.set('stopped', null)
    const { child, exited } = running
    if (process.platform === 'win32') {
      // A console program with no window ignores a polite close; see ChildTunnel.stop.
      killTetheredTree(child, 'SIGKILL')
    } else {
      killTetheredTree(child, 'SIGTERM')
      const grace = setTimeout(() => killTetheredTree(child, 'SIGKILL'), STOP_GRACE_MS)
      void exited.then(() => clearTimeout(grace))
    }
    await exited
  }

  /** Stop for good, at daemon shutdown: nothing starts after it. */
  async shutdown(): Promise<void> {
    this.closed = true
    await this.stop()
  }

  private async start(launch: WhisperLaunch): Promise<number> {
    if (this.closed) throw new WhisperStartError('TurboLLM is shutting down.', [])
    this.set('starting', null)
    const port = await this.portToSpawnOn(launch)
    mkdirSync(dirname(this.logPath), { recursive: true })
    const log = new RotatingLogStream(this.logPath, LOG_MAX_BYTES)
    // Best-effort, like the engine log: an unlistened write error (a full disk) would take the daemon down.
    log.on('error', () => {})
    const args = whisperServerArgs(launch, port)
    log.write(`[turbollm] starting ${launch.binPath} ${args.join(' ')}\n`)

    const child = (this.opts.spawn ?? spawnTethered)(
      launch.binPath, args,
      { cwd: dirname(launch.binPath), windowsHide: true, env: whisperServerEnv(launch.binPath), stdio: ['ignore', 'pipe', 'pipe'] },
      // 'engine', as an inference engine is: a program that starts nothing of its own, which is what lets the Android
      // app run it under its death-signal helper (util/tether.ts), and one its owner stops (close() calls stop()).
      { kind: 'engine' },
    )
    const releasePort = holdPort(port)
    child.stdout?.pipe(log, { end: false })
    child.stderr?.pipe(log, { end: false })
    // The last lines it wrote, kept here as well as in the log: a process that dies while starting has usually just
    // said why, and the log file may not have those lines yet when its exit is seen (and is emptied by the next
    // start, which for the Android app's GPU server follows at once, on the CPU one).
    const recent: string[] = []
    let deviceLines: string[] = []
    const remember = (chunk: Buffer): void => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter((line) => line.trim() !== '')
      recent.push(...lines)
      if (recent.length > RECENT_LINES) recent.splice(0, recent.length - RECENT_LINES)
      deviceLines = keepDeviceLines(deviceLines, lines)
      running.device = parseWhisperDevice(deviceLines) ?? running.device
    }
    child.stdout?.on('data', remember)
    child.stderr?.on('data', remember)
    log.once('error', () => {
      child.stdout?.resume()
      child.stderr?.resume()
    })

    let spawnError: Error | null = null
    let exitCode: number | null | undefined
    const exited = new Promise<void>((resolve) => {
      // A binary that cannot be started at all (deleted, not executable, the wrong architecture) reports 'error' and
      // never 'exit'. Unlistened, Node would throw it as an uncaught exception.
      child.once('error', (e) => {
        if (child.pid !== undefined) return
        spawnError = e
        resolve()
      })
      child.once('exit', (code) => {
        exitCode = code
        resolve()
      })
    })
    /** Resolves once an exited process's output has all arrived, or it has had long enough to hand it over. */
    const lastWords = new Promise<void>((resolve) => {
      child.once('close', () => resolve())
      void exited.then(() => sleep(LAST_WORDS_MS)).then(resolve)
    })
    void exited.then(() => {
      releasePort()
      log.end()
      // An exit nobody asked for (a crash, the user killing it): the next transcription starts a fresh one.
      if (this.running?.child === child) {
        this.running = null
        if (this.current === 'ready') this.set('stopped', null)
      }
    })

    const running: Running = { child, launch, exited, port: null, stopping: false, device: null }
    this.running = running
    try {
      await this.waitReady(port, exited, () => spawnError, () => exitCode, async () => {
        await lastWords
        return recent.length > 0 ? recent.slice(-20) : readTail(this.logPath, 20)
      })
    } catch (e) {
      if (this.running === running) this.running = null
      if (!running.stopping) this.keepFailedStart(launch, args, recent)
      // The start failed, unless stop() ended it on purpose. Told apart by the flag, not by `running` having been
      // cleared: a process that dies while loading is cleared by its own exit before this runs, and that is exactly
      // the failure to show (a model file whisper cannot read).
      if (!running.stopping) this.set('error', e instanceof Error ? e.message : String(e))
      killTetheredTree(child, 'SIGKILL')
      throw e
    }
    if (running.stopping) throw new WhisperStartCancelled()
    running.port = port
    this.set('ready', null)
    this.armIdle()
    return port
  }

  /** A free port for `launch`, unless the daemon began shutting down, a stop() came while it was found, or the start
   *  gate refuses it now: then the start ends here, before anything is spawned. */
  private async portToSpawnOn(launch: WhisperLaunch): Promise<number> {
    const unspawned = { cancelled: false }
    this.unspawned = unspawned
    try {
      const port = await (this.opts.freePort ?? freePort)()
      if (this.closed) {
        this.set('stopped', null)
        throw new WhisperStartError('TurboLLM is shutting down.', [])
      }
      if (unspawned.cancelled || this.opts.mayStart?.(launch) === false) {
        this.set('stopped', null)
        throw new WhisperStartCancelled()
      }
      return port
    } finally {
      if (this.unspawned === unspawned) this.unspawned = null
    }
  }

  /** whisper-server loads its model before it opens its port, so "not ready" is a refused connection, and only a 200
   *  from /health means a transcription will be answered. */
  private async waitReady(
    port: number, exited: Promise<void>, spawnError: () => Error | null, exitCode: () => number | null | undefined,
    tailOf: () => Promise<string[]>,
  ): Promise<number> {
    const deadline = Date.now() + this.startTimeoutMs
    let gone = false
    void exited.then(() => { gone = true })
    for (;;) {
      if (gone) {
        const e = spawnError()
        if (e) throw new WhisperStartError(`whisper-server could not be started: ${e.message}`, [])
        const tail = await tailOf()
        throw new WhisperStartError(startFailureMessage(exitCode(), tail), tail)
      }
      if (await healthy(port)) return port
      if (Date.now() > deadline) {
        throw new WhisperStartError(
          `whisper-server did not become ready within ${Math.round(this.startTimeoutMs / 1000)} seconds.`,
          readTail(this.logPath, 20),
        )
      }
      await Promise.race([sleep(HEALTH_POLL_MS), exited])
    }
  }

  /** What a start that failed was started with and said, in a file of its own beside the log: the log itself is
   *  emptied by the next start. Best-effort. */
  private keepFailedStart(launch: WhisperLaunch, args: string[], recent: string[]): void {
    try {
      const path = join(dirname(this.logPath), 'whisper-server.failed.log')
      writeFileSync(path, [`[turbollm] ${new Date().toISOString()} this start failed: ${launch.binPath} ${args.join(' ')}`, ...recent, ''].join('\n'))
    } catch {
      /* a full or read-only disk: the reason is still in the error */
    }
  }

  private set(state: WhisperState, error: string | null): void {
    if (this.current === state && this.errorMessage === error) return
    this.current = state
    this.errorMessage = error
    this.opts.onChange?.()
  }

  private armIdle(): void {
    this.clearIdle()
    if (this.inFlight > 0 || !this.running || this.idleMs <= 0) return
    this.idleTimer = setTimeout(() => { void this.stop() }, this.idleMs)
    this.idleTimer.unref()
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }
}

/** PURE: whisper-server's command line. `-l auto` is only the default for a request that names no language (ours
 *  always do); `-ng` keeps whisper off the GPU. */
export function whisperServerArgs(launch: WhisperLaunch, port: number): string[] {
  return [
    '--host', '127.0.0.1',
    '--port', String(port),
    '-m', launch.modelPath,
    '-l', 'auto',
    ...(launch.threads && launch.threads > 0 ? ['-t', String(Math.floor(launch.threads))] : []),
    ...(launch.gpu ? [] : ['-ng']),
    ...(launch.gpuIndex !== undefined ? ['-dev', String(launch.gpuIndex)] : []),
  ]
}

const DEVICE_LINE = /whisper_backend_init_gpu: device (\d+): (.+) \(type: (\d+)\)$/
const USING_LINE = /whisper_backend_init_gpu: using (.+) backend$/
const NO_GPU_LINE = /whisper_backend_init_gpu: (?:no GPU found|.*failed to initialize)/
/** CUDA's own line naming each card: `Device 0: NVIDIA GeForce RTX 5070 Ti, compute capability 12.0, …`. */
const CUDA_ADAPTER_LINE = /^\s*Device (\d+): (.+?), compute capability/

/** PURE: the lines of whisper-server's output that say which device it uses: `collected` so far and those in `chunk`,
 *  the newest RECENT_LINES of them. The verdict is parsed from these, so the output that follows it (a line or more per
 *  request) never pushes the adapter's name or its memory kind out. */
export function keepDeviceLines(collected: readonly string[], chunk: readonly string[]): string[] {
  return [...collected, ...chunk.filter(saysWhichDevice)].slice(-RECENT_LINES)
}

function saysWhichDevice(line: string): boolean {
  return [DEVICE_LINE, USING_LINE, NO_GPU_LINE, CUDA_ADAPTER_LINE].some((pattern) => pattern.test(line))
}

const BACKEND_OF_DEVICE: readonly [RegExp, SttGpuBackend][] = [
  [/^CUDA\d+$/, 'cuda'], [/^ROCm\d+$/, 'rocm'], [/^Vulkan\d+$/, 'vulkan'], [/^SYCL\d+$/, 'sycl'],
  [/^MTL\d+$|^Metal$/, 'metal'], [/OpenCL/, 'opencl'],
]

/** PURE: the device a whisper-server start says it uses, from its output lines; null when it has not said. The last
 *  verdict wins. */
export function parseWhisperDevice(lines: readonly string[]): ParsedDevice | null {
  const devices = listedDevices(lines)
  let verdict: { gpu: string | null; line: string } | null = null
  for (const line of lines) {
    const using = USING_LINE.exec(line)
    if (using) verdict = { gpu: using[1], line: line.trim() }
    else if (NO_GPU_LINE.test(line)) verdict = { gpu: null, line: line.trim() }
  }
  if (verdict === null) return null
  if (verdict.gpu === null) return { kind: 'cpu', name: 'CPU', backend: null, memory: null, index: null, devices, line: verdict.line }
  return chosenGpu(verdict.gpu, devices, lines, verdict.line)
}

function listedDevices(lines: readonly string[]): ParsedDevice['devices'] {
  return lines.flatMap((line) => {
    const m = DEVICE_LINE.exec(line)
    return m ? [{ index: Number(m[1]), name: m[2], type: Number(m[3]) }] : []
  })
}

function chosenGpu(deviceName: string, devices: ParsedDevice['devices'], lines: readonly string[], line: string): ParsedDevice {
  const chosen = devices.findLast((d) => d.name === deviceName)
  const backend = BACKEND_OF_DEVICE.find(([pattern]) => pattern.test(deviceName))?.[1] ?? null
  return {
    kind: 'gpu',
    name: (backend === 'cuda' ? cudaAdapterName(deviceName, lines) : null) ?? deviceName,
    backend,
    memory: memoryOfType(chosen?.type),
    index: chosen?.index ?? null,
    devices,
    line,
  }
}

function memoryOfType(type: number | undefined): SttGpuMemory | null {
  if (type === 1) return 'dedicated'
  if (type === 2) return 'shared'
  return null
}

/** CUDA numbers its cards itself (`CUDA0` is its `Device 0`), apart from ggml's device numbers. */
function cudaAdapterName(deviceName: string, lines: readonly string[]): string | null {
  const cudaIndex = deviceName.slice('CUDA'.length)
  for (const line of lines) {
    const m = CUDA_ADAPTER_LINE.exec(line)
    if (m && m[1] === cudaIndex) return m[2]
  }
  return null
}

/** whisper gains little past this many threads, and the chat model is on the same cores. */
const MAX_THREADS = 8

/** PURE: the thread count to start whisper with, or undefined to leave it whisper's default of four. Only a CPU with
 *  fast and slow cores is told: every step waits for its slowest thread, so on a phone with two fast cores four
 *  threads are slower than two, and on one with more than four the default leaves fast cores idle. */
export function whisperThreads(sys: { perfCores?: number }): number | undefined {
  return sys.perfCores && sys.perfCores > 0 ? Math.min(MAX_THREADS, Math.floor(sys.perfCores)) : undefined
}

/** PURE: a start that ended with the process exiting, as a sentence. whisper-server prints why on its last lines. */
export function startFailureMessage(exitCode: number | null | undefined, logTail: string[]): string {
  const reason = [...logTail].reverse().find((line) => /error|failed|cannot|not found|no such/i.test(line))
  const code = typeof exitCode === 'number' ? ` (exit code ${exitCode})` : ''
  return reason
    ? `whisper-server stopped while starting${code}: ${reason.trim().slice(0, 300)}`
    : `whisper-server stopped while starting${code}.`
}

/** PURE: whether a server started with `a` can serve `b` as it is. */
export function sameLaunch(a: WhisperLaunch, b: WhisperLaunch): boolean {
  return a.binPath === b.binPath && a.modelPath === b.modelPath && a.gpu === b.gpu && (a.threads ?? 0) === (b.threads ?? 0)
    && a.gpuIndex === b.gpuIndex
}

async function healthy(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })
    await res.body?.cancel()
    return res.status === 200
  } catch {
    return false
  }
}

/** A loopback port nothing is listening on, chosen by the OS. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address()
      const port = typeof address === 'object' && address ? address.port : 0
      srv.close(() => (port ? resolve(port) : reject(new Error('no_free_port'))))
    })
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
