// The system-wide stop hotkey: Ctrl+Alt+Shift+Escape, held by a small X11 client of our own (desktop-hotkey-x11.py),
// so that a run can be stopped from any program, not only from the Computer tab. A session where that cannot be
// registered says so once and the Stop button still ends the run.
import type { ChildProcess, spawn, SpawnOptions } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { spawnTethered } from '../util/tether'
import { onPath } from './desktop-commands'

/** What the hotkey is, as the helper takes it and as the app says it. */
export const STOP_HOTKEY = 'Ctrl+Alt+Shift+Escape'

const REGISTER_TIMEOUT_MS = 5_000
/** Windows PowerShell compiles the declarations before it can register, which takes seconds on a busy machine. */
const WIN32_REGISTER_TIMEOUT_MS = 20_000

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

/** The Windows hotkey, held by RegisterHotKey in Windows PowerShell: one line out, then the press. */
export const WIN32_HOTKEY_SCRIPT = [
  'Add-Type -Name W -Namespace W -MemberDefinition \'[DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk); [DllImport("user32.dll")] public static extern bool GetMessage(out MSG m, IntPtr h, uint a, uint b); public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }\'',
  '$ok = [W.W]::RegisterHotKey([IntPtr]::Zero, 1, 0x0002 -bor 0x0001 -bor 0x0004, 0x1B)',
  "if (-not $ok) { 'unsupported: another program already holds that combination'; exit 3 }",
  "'registered'",
  '$m = New-Object W.W+MSG',
  'while ([W.W]::GetMessage([ref]$m, [IntPtr]::Zero, 0, 0)) { if ($m.message -eq 0x0312) { \'pressed\'; exit 0 } }',
].join('; ')

export function createStopHotkey(options: StopHotkeyOptions = {}): StopHotkey {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const has = options.has ?? ((file: string) => onPath(file, env))
  const python = options.python ?? 'python3'
  // Tied to the daemon: a helper that outlived it would keep holding the combination.
  const spawnChild = options.spawnChild
    ?? ((file: string, args: readonly string[], spawnOptions: SpawnOptions) => spawnTethered(file, args, spawnOptions, { kind: 'probe' }))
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
      const windows = platform === 'win32' ? ['powershell.exe', 'powershell', 'pwsh.exe', 'pwsh'].find(has) : undefined
      const linux = platform === 'linux' && env.DISPLAY && has(python)
      // Without a way to hold the key, the button on screen is how a run is stopped.
      if (!windows && !linux) return Promise.resolve('unsupported')
      return new Promise((resolve) => {
        let settled = false
        const settle = (answer: 'registered' | 'unsupported') => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(answer)
        }
        const [file, args] = windows
          ? [windows, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WIN32_HOTKEY_SCRIPT]]
          : [python, [options.script ?? scriptPath()]]
        const helper = spawnChild(file, args, {
          // Nothing of the run is told to it: it listens for one key and says when it is pressed.
          env: { ...env, PYTHONDONTWRITEBYTECODE: '1' },
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        })
        child = helper
        const timer = setTimeout(() => {
          release()
          settle('unsupported')
        }, windows ? WIN32_REGISTER_TIMEOUT_MS : REGISTER_TIMEOUT_MS)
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
