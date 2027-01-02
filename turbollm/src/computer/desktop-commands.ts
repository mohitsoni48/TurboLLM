// Running the small programs a screen run needs (xdotool, scrot, xprop), and finding them on the PATH the way a shell
// would. They are tied to the daemon: typing a long text takes a while, and must not go on after the daemon is gone.
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { tetheredExecFile } from '../util/tether'

export interface CommandResult {
  stdout: string
  stderr: string
}

export const COMMAND_TIMEOUT_MS = 10_000

const execTethered = tetheredExecFile({ kind: 'probe' })

export function onPath(file: string, env: NodeJS.ProcessEnv = process.env): boolean {
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    try {
      const path = join(dir, file)
      if (statSync(path).isFile()) {
        accessSync(path, constants.X_OK)
        return true
      }
    } catch {
      // Not there: the next directory may have it.
    }
  }
  return false
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  /** Ends the program, so that a stopped run does not go on typing. */
  signal?: AbortSignal
}

export function execCommand(file: string, args: readonly string[], options: RunOptions = {}): Promise<CommandResult> {
  return execTethered(file, args, {
    timeout: options.timeoutMs ?? COMMAND_TIMEOUT_MS, windowsHide: true, env: options.env, signal: options.signal,
  })
}
