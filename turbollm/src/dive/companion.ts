// Turbo Dive's own program (turbollm/dive, Rust): the command bar, the marks on the screen, and the hands. A browser
// page cannot do any of that, so the daemon starts it while the feature is on and ends it with itself.
//
// They talk over the program's stdin and stdout, one JSON object a line (dive/shell/src/link.rs). Nothing here can hand
// it a task: those are typed into the bar, by someone at this computer.
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { eventBus } from '../events/bus'
import { spawnTethered } from '../util/tether'

/** What the program may open in the browser. */
const PAGES: Record<string, string> = { models: '/models', voice: '/settings?section=voice' }

/** The invalidation key for everything the Turbo Dive page shows (web/src/lib/live-events.ts). */
export const DIVE_KEY = 'dive'

export type DiveMode = 'show_me' | 'do_it'
export type DivePace = 'deliberate' | 'balanced' | 'fast'
export interface DiveSettings { shortcut: string; mode: DiveMode; do_it_agreed: boolean; pace: DivePace }
export type DiveAsk =
  | { do: 'open' } | { do: 'stop' } | { do: 'clear_history' }
  | { do: 'mode'; mode: DiveMode } | { do: 'pace'; pace: DivePace } | { do: 'shortcut'; keys: string }
export interface DiveStep { at: number; mode: DiveMode; action: string; target: string | null; window: string; result: string }
export interface DiveView {
  running: boolean
  /** Why it does not run, or what went wrong last. */
  problem: string | null
  /** Null until the program has said them. */
  settings: DiveSettings | null
  shortcutProblem: string | null
  working: boolean
}

type Tell =
  | { tell: 'state'; settings: DiveSettings; shortcut_problem: string | null; working: boolean }
  | { tell: 'open_page'; page: string }
  | { tell: 'problem'; text: string }

export interface DiveOptions {
  /** Its settings and its history lie here. */
  dataDir: () => string
  /** Opens a page of the web UI in the browser. */
  openPage: (path: string) => void
  /** Where the program is, or null when this install has none. */
  program?: () => string | null
  /** Tests: starts a stand-in. */
  start?: (program: string, env: NodeJS.ProcessEnv) => ChildProcess
}

const NAME = process.platform === 'win32' ? 'turbo-dive.exe' : 'turbo-dive'
/** After its input has ended, how long the program may take to leave. */
const LEAVES_WITHIN_MS = 2000

/** TURBOLLM_DIVE_PATH, then beside the built daemon (dist/native). Run from source (src/dive), a build in the source tree
 *  instead: from an installed package that path would lead into another package's folder. */
export function findDiveProgram(env: NodeJS.ProcessEnv = process.env, here = import.meta.dirname, exists: (path: string) => boolean = existsSync): string | null {
  if (env.TURBOLLM_DIVE_PATH) return exists(env.TURBOLLM_DIVE_PATH) ? env.TURBOLLM_DIVE_PATH : null
  const fromSource = basename(here) === 'dive' && basename(dirname(here)) === 'src'
  const path = fromSource ? join(here, '..', '..', 'dive', 'target', 'release', NAME) : join(here, 'native', NAME)
  return exists(path) ? path : null
}

/** Starts the program so that what the USER has it open (Notepad, a browser) outlives TurboLLM.
 *
 *  Windows: not through spawnTethered, on purpose. Its job sentinel puts a child and everything the child starts in a
 *  job that ends them all with the daemon, and the user's own programs would be closed with it. libuv's own job lets
 *  what the program starts go free, and still ends the program itself when the daemon dies. `windowsHide` stays off:
 *  it would also hide the program's first window.
 *  Elsewhere (developers only) `end: 'term'` ends the program alone. */
export function startDiveProgram(
  program: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform,
  plain: (file: string, args: string[], options: SpawnOptions) => ChildProcess = spawn,
): ChildProcess {
  const options: SpawnOptions = { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: false }
  return platform === 'win32' ? plain(program, [], options) : spawnTethered(program, [], options, { kind: 'dive', end: 'term' })
}

export class DiveCompanion {
  private child: ChildProcess | null = null
  private leaving: Promise<void> | null = null
  private url: string | null = null
  private wanted = false
  private problem: string | null = null
  private told: Extract<Tell, { tell: 'state' }> | null = null

  constructor(private readonly opts: DiveOptions) {}

  /** The daemon listens at `url` from now on. */
  listensAt(url: string): void {
    this.url = url
    if (this.child) this.write({ do: 'address', url })
    else if (this.wanted) void this.start()
  }

  /** Runs it, or not. Turning it on before the daemon listens starts it once it does. */
  async turn(on: boolean): Promise<void> {
    this.wanted = on
    await (on ? this.start() : this.stop())
  }

  /** Whether there is a program to run at all. */
  isInstalled(): boolean {
    return (this.opts.program ?? findDiveProgram)() !== null
  }

  view(): DiveView {
    const running = this.child !== null && this.leaving === null
    return {
      running, problem: this.problem,
      settings: running ? this.told?.settings ?? null : null,
      shortcutProblem: running ? this.told?.shortcut_problem ?? null : null,
      working: running && (this.told?.working ?? false),
    }
  }

  /** False when the program does not run. */
  ask(what: DiveAsk): boolean {
    if (!this.child || this.leaving) return false
    this.problem = null
    return this.write(what)
  }

  /** What it did, the newest first. The program writes the file and never puts typed text in it. */
  history(): DiveStep[] {
    try {
      const rows = JSON.parse(readFileSync(this.historyFile(), 'utf8')) as { at: number; step: Omit<DiveStep, 'at'> }[]
      return rows.map(({ at, step }) => ({ at, mode: step.mode, action: step.action, target: step.target, window: step.window, result: step.result })).reverse()
    } catch {
      return []
    }
  }

  clearHistory(): void {
    // A running program keeps the history in memory and would write it again.
    if (!this.ask({ do: 'clear_history' })) rmSync(this.historyFile(), { force: true })
    this.changed()
  }

  private historyFile(): string {
    return join(this.opts.dataDir(), 'history.json')
  }

  private async start(): Promise<void> {
    await this.leaving
    if (this.child || !this.wanted || !this.url) return
    this.told = null
    this.problem = null
    const program = (this.opts.program ?? findDiveProgram)()
    if (!program) {
      this.problem = 'This TurboLLM came without the Turbo Dive program. When you run it from source, build the program with: npm run build:dive'
      return this.changed()
    }
    const env = { ...process.env, TURBO_DIVE_URL: this.url, TURBO_DIVE_DATA: this.opts.dataDir() }
    let child: ChildProcess
    try {
      child = (this.opts.start ?? startDiveProgram)(program, env)
    } catch (e) {
      this.problem = `Turbo Dive did not start: ${e instanceof Error ? e.message : String(e)}`
      return this.changed()
    }
    this.child = child
    let lastWords = ''
    child.stdin?.on('error', () => { /* it has left; 'exit' tells why */ })
    child.stderr?.on('data', (b: Buffer) => { lastWords = (lastWords + b.toString()).slice(-600) })
    if (child.stdout) createInterface({ input: child.stdout }).on('line', (line) => this.hear(line))
    const gone = (why: string) => {
      if (this.child !== child) return
      this.child = null
      this.told = null
      if (this.wanted && !this.leaving) this.problem = why
      this.changed()
    }
    child.once('error', (e) => gone(`Turbo Dive did not start: ${e.message}`))
    child.once('exit', (code, signal) => {
      // Its last words say why only when it chose to end.
      const said = signal ? '' : lastWords.trim().split('\n').at(-1)
      gone(`Turbo Dive ended by itself (${signal ?? `code ${code}`}).${said ? ` ${said}` : ''}`)
    })
    this.changed()
  }

  /** Ends the program, and only the program. */
  private stop(): Promise<void> {
    const child = this.child
    this.problem = null
    if (!child) return this.leaving ?? Promise.resolve()
    this.leaving ??= new Promise<void>((done) => {
      const force = setTimeout(() => child.kill('SIGKILL'), LEAVES_WITHIN_MS)
      child.once('exit', () => {
        clearTimeout(force)
        this.leaving = null
        this.changed()
        done()
      })
      child.stdin?.end()
    })
    this.changed()
    return this.leaving
  }

  private write(what: DiveAsk | { do: 'address'; url: string }): boolean {
    this.child?.stdin?.write(`${JSON.stringify(what)}\n`)
    return true
  }

  private hear(line: string): void {
    let said: Tell
    try {
      said = JSON.parse(line) as Tell
    } catch {
      return // not for us: a library's own chatter
    }
    if (said.tell === 'state') this.told = said
    else if (said.tell === 'problem') this.problem = said.text
    else if (said.tell === 'open_page') this.opts.openPage(PAGES[said.page] ?? '/dive')
    this.changed()
  }

  private changed(): void {
    eventBus.emit(DIVE_KEY)
  }
}
