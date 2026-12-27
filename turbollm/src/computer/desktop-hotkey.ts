// The system-wide stop hotkey: Ctrl+Alt+Shift+Escape, held by a small X11 client of our own (desktop-hotkey-x11.py),
// so that a run can be stopped from any program, not only from the Computer tab. A session where that cannot be
// registered says so once and the Stop button still ends the run.
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { onPath } from './desktop-commands'

/** What the hotkey is, as the helper takes it and as the app says it. */
export const STOP_HOTKEY = 'Ctrl+Alt+Shift+Escape'

const REGISTER_TIMEOUT_MS = 5_000

export interface StopHotkey {
  /** Starts watching for the hotkey. Answers whether this machine took it. */
  register(onPress: () => void): Promise<'registered' | 'unsupported'>
  release(): void
}

export interface StopHotkeyOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  has?: (file: string) => boolean
  /** The helper, for a test that runs it from another place. */
  script?: string
  python?: string
  spawnChild?: typeof spawn
}

const scriptPath = (): string => join(fileURLToPath(new URL('.', import.meta.url)), 'desktop-hotkey-x11.py')

export function createStopHotkey(options: StopHotkeyOptions = {}): StopHotkey {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const has = options.has ?? ((file: string) => onPath(file, env))
  const python = options.python ?? 'python3'
  const spawnChild = options.spawnChild ?? spawn
  let child: ChildProcess | null = null

  const release = (): void => {
    const running = child
    child = null
    if (!running || running.exitCode !== null) return
    running.kill('SIGTERM')
  }

  return {
    release,

    register(onPress: () => void): Promise<'registered' | 'unsupported'> {
      release()
      // X11 only, and the helper needs Python 3; without either, the button on screen is the way to stop.
      if (platform !== 'linux' || !env.DISPLAY || !has(python)) return Promise.resolve('unsupported')
      return new Promise((resolve) => {
        let settled = false
        const settle = (answer: 'registered' | 'unsupported') => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(answer)
        }
        const helper = spawnChild(python, [options.script ?? scriptPath()], {
          // Nothing of the run is told to it: it listens for one key and says when it is pressed.
          env: { ...env, PYTHONDONTWRITEBYTECODE: '1' },
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        })
        child = helper
        const timer = setTimeout(() => {
          release()
          settle('unsupported')
        }, REGISTER_TIMEOUT_MS)
        timer.unref()
        let heard = ''
        helper.stdout?.on('data', (chunk: Buffer) => {
          heard += chunk.toString('utf8')
          const lines = heard.split('\n')
          heard = lines.pop() ?? ''
          for (const line of lines) {
            const said = line.trim()
            if (said === 'registered') settle('registered')
            else if (said === 'pressed') onPress()
            else if (said.startsWith('unsupported')) {
              release()
              settle('unsupported')
            }
          }
        })
        helper.on('error', () => settle('unsupported'))
        helper.on('exit', () => {
          if (child === helper) child = null
          settle('unsupported')
        })
      })
    },
  }
}
