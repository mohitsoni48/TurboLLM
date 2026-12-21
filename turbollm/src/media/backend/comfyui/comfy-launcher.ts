// Starts a stopped local ComfyUI with the start command the user typed (MGEN-C-003): run once, as typed, in the
// working folder, as the user running TurboLLM, detached, and never stopped by TurboLLM. A start that cannot run the
// command, or after which ComfyUI does not answer within the start timeout, fails.
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import type { MediaClock } from '../../clock'
import { MGEN_LIMITS } from '../../domain/values'

/** How often a starting ComfyUI is asked whether it answers yet. */
const HEALTH_POLL_MS = 500

export type StartOutcome = 'ready' | 'start_failed'

export interface StartRequest {
  command: string
  folder: string
  /** Whether ComfyUI answers at its address. */
  answers(): Promise<boolean>
  signal: AbortSignal
}

export class ComfyLauncher {
  private running: Promise<StartOutcome> | null = null

  constructor(private readonly clock: MediaClock) {}

  isStarting(): boolean {
    return this.running !== null
  }

  /** Starts ComfyUI, or joins the start already under way. */
  start(request: StartRequest): Promise<StartOutcome> {
    this.running ??= this.run(request).finally(() => {
      this.running = null
    })
    return this.running
  }

  private async run(request: StartRequest): Promise<StartOutcome> {
    const argv = splitCommand(request.command)
    if (argv.length === 0 || !isFolder(request.folder)) return 'start_failed'
    if (!(await launch(argv, request.folder))) return 'start_failed'
    return this.untilAnswers(request)
  }

  private untilAnswers(request: StartRequest): Promise<StartOutcome> {
    const deadline = this.clock.now() + MGEN_LIMITS.startTimeoutMs
    return new Promise<StartOutcome>((resolve) => {
      const check = async (): Promise<void> => {
        if (request.signal.aborted) return resolve('start_failed')
        if (await request.answers()) return resolve('ready')
        if (this.clock.now() >= deadline) return resolve('start_failed')
        this.clock.setTimeout(() => void check(), Math.min(HEALTH_POLL_MS, Math.max(1, deadline - this.clock.now())))
      }
      void check()
    })
  }
}

/** Runs the program detached; resolves false when it could not be run at all. */
function launch(argv: string[], cwd: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, detached: true, stdio: 'ignore' })
    child.once('error', (error) => {
      console.warn(`[media] the ComfyUI start command could not be run: ${error.message}`)
      resolve(false)
    })
    child.once('spawn', () => {
      child.unref()
      resolve(true)
    })
  })
}

function isFolder(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory()
}

/** One piece of a command line: a double-quoted run, a single-quoted run, an escaped character, a space, or a bare run. */
const PIECE = /"((?:\\.|[^"\\])*)"?|'([^']*)'?|\\(.)|(\s+)|([^\s"'\\]+)/gs

/** Splits a command line as a shell would split words: whitespace separates, quotes group, a backslash escapes. */
export function splitCommand(command: string): string[] {
  const words: string[] = []
  let word: string | null = null
  for (const [, doubled, single, escaped, space, bare] of command.matchAll(PIECE)) {
    if (space !== undefined) {
      if (word !== null) words.push(word)
      word = null
    } else word = (word ?? '') + (doubled?.replace(/\\(.)/gs, '$1') ?? single ?? escaped ?? bare ?? '')
  }
  if (word !== null) words.push(word)
  return words
}
