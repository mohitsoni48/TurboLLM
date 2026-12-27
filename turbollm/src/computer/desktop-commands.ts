// Running the small programs a screen run needs (xdotool, scrot, xprop), and finding them on the PATH the way a shell
// would. They are trivially short, so they are run directly with a time limit; the daemon's lifeline is for programs
// that outlive a call, and the stop hotkey's own helper is started that way.
import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export interface CommandResult {
  stdout: string
  stderr: string
}

const COMMAND_TIMEOUT_MS = 10_000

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
  return new Promise((resolve, reject) => {
    execFile(file, [...args], {
      timeout: options.timeoutMs ?? COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true,
      env: options.env, signal: options.signal,
    }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }))
      else resolve({ stdout, stderr })
    })
  })
}
