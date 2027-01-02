// The Linux screen: the pointer and keyboard through xdotool, the picture through scrot (or ImageMagick), and the
// focused window through the desktop itself. X11 only: a Wayland session reports why instead.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMMAND_TIMEOUT_MS, type CommandResult, execCommand, onPath, type RunOptions } from './desktop-commands'
import { type Desktop, type DesktopAction, type DesktopObservation, type DesktopResult, type DesktopWindow, sameWindow, typingTimeMs } from './desktop'
import { createStopHotkey } from './desktop-hotkey'

export interface X11DesktopOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** Whether a program is on the PATH. */
  has?: (file: string) => boolean
  /** Runs a program and answers what it wrote. */
  run?: (file: string, args: readonly string[], options?: RunOptions) => Promise<CommandResult>
}

/** `xdotool getdisplaygeometry` writes the size as two numbers. */
export function parseDisplayGeometry(stdout: string): { width: number; height: number } | null {
  const [width, height] = stdout.trim().split(/\s+/).map(Number)
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? { width, height } : null
}

/** `xdotool getmouselocation --shell` writes X, Y and the window under the pointer. */
export function parsePointer(stdout: string): { x: number; y: number; window: string } | null {
  const fields = new Map(stdout.split('\n').map((line) => line.split('=') as [string, string]))
  const x = Number(fields.get('X'))
  const y = Number(fields.get('Y'))
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null
  return { x, y, window: (fields.get('WINDOW') ?? '').trim() }
}

/** `xprop -id <window> WM_CLASS` writes the program's own names, the last of which is the program. */
export function parseWmClass(stdout: string): string {
  const quoted = [...stdout.matchAll(/"([^"]*)"/g)].map((match) => match[1])
  return quoted.at(-1)?.trim() ?? ''
}

/** The desktop's own number for a window, or null when it is the desktop itself or unreadable. */
export function parseWindowId(stdout: string): string | null {
  const id = stdout.trim().split('\n')[0]?.trim() ?? ''
  // 0 and 1 are the desktop itself and "whatever the pointer is over": neither is a window the user works in.
  return /^\d+$/.test(id) && id !== '0' && id !== '1' ? id : null
}

/** The keys xdotool presses, as normalizeKey writes them. */
export function xdotoolKey(key: string): string {
  return key
}

export function createX11Desktop(options: X11DesktopOptions = {}): Desktop {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const has = options.has ?? ((file: string) => onPath(file, env))
  const run = options.run ?? execCommand
  const hotkey = createStopHotkey({ platform, env, has })
  // Replaced on release, so that ending a run stops whatever is still typing and the next run starts afresh.
  let ending = new AbortController()
  const capture = () => (has('scrot') ? 'scrot' : has('import') ? 'import' : null)

  const unsupported = (): string | null => {
    if (platform !== 'linux') return 'Screen control is built for Linux X11 so far, not for this system.'
    // GNOME and KDE on Wayland set DISPLAY too, for X11 programs: xdotool would then see only those.
    if (env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE?.toLowerCase() === 'wayland') {
      return 'This is a Wayland session, and screen control needs X11.'
    }
    if (!env.DISPLAY) return 'A desktop session is needed to control the screen.'
    if (!has('xdotool')) return 'Install xdotool to control the screen.'
    if (!capture()) return 'Install scrot or ImageMagick to capture the screen.'
    return null
  }

  async function windowOf(id: string | null, options?: RunOptions): Promise<DesktopWindow | null> {
    if (!id) return null
    const [name, app] = await Promise.all([
      run('xdotool', ['getwindowname', id], options).then((result) => result.stdout.trim()).catch(() => ''),
      run('xprop', ['-id', id, 'WM_CLASS'], options).then((result) => parseWmClass(result.stdout)).catch(() => ''),
    ])
    // The desktop itself has no title and no program.
    return name || app ? { id, title: name, app } : null
  }

  /** Where the pointer is and the window under it, after moving it when `move` says where. */
  const pointerAt = async (move: readonly string[] = [], options?: RunOptions) =>
    parsePointer((await run('xdotool', [...move, 'getmouselocation', '--shell'], options)).stdout)

  // The focused window is the one the user works in; without a window manager there is none, so the window under the
  // pointer stands in for it.
  const focusedOr = async (underPointer: string, options?: RunOptions) => {
    const focused = parseWindowId(await run('xdotool', ['getwindowfocus'], options).then((r) => r.stdout).catch(() => ''))
    return windowOf(focused ?? (underPointer || null), options)
  }

  /** The window the action's input would reach now. */
  async function reached(action: DesktopAction, options: RunOptions): Promise<DesktopWindow | null> {
    const pointer = await pointerAt('x' in action ? ['mousemove', String(action.x), String(action.y)] : [], options)
    const underPointer = pointer?.window ?? ''
    return action.type === 'type' || action.type === 'key' ? focusedOr(underPointer, options) : windowOf(underPointer || null, options)
  }

  return {
    unsupported,

    async observe(): Promise<DesktopObservation> {
      const geometry = parseDisplayGeometry((await run('xdotool', ['getdisplaygeometry'])).stdout)
      if (!geometry) throw new Error('The screen size could not be read.')
      const pointer = (await pointerAt()) ?? { x: 0, y: 0, window: '' }
      return { screen: geometry, pointer: { x: pointer.x, y: pointer.y }, window: await focusedOr(pointer.window) }
    },

    async windowAt(x: number, y: number): Promise<DesktopWindow | null> {
      return windowOf((await pointerAt(['mousemove', String(x), String(y)]))?.window || null)
    },

    async act(action: DesktopAction, expected: DesktopWindow | null): Promise<DesktopResult> {
      const { signal } = ending
      try {
        if (!sameWindow(await reached(action, { signal }), expected)) return { ok: false, changed: true }
        // A run that ended while the window was looked up sends nothing.
        signal.throwIfAborted()
        if (action.type === 'click') {
          await run('xdotool', ['mousemove', String(action.x), String(action.y), 'click', action.button === 'right' ? '3' : '1'], { signal })
        } else if (action.type === 'double_click') {
          await run('xdotool', ['mousemove', String(action.x), String(action.y), 'click', '--repeat', '2', '--delay', '120', '1'], { signal })
        } else if (action.type === 'type') {
          await run('xdotool', ['type', '--clearmodifiers', '--delay', '12', '--', action.text], {
            signal, timeoutMs: COMMAND_TIMEOUT_MS + typingTimeMs(action.text),
          })
        } else if (action.type === 'key') {
          await run('xdotool', ['key', '--clearmodifiers', xdotoolKey(action.key)], { signal })
        } else {
          await run('xdotool', ['click', '--repeat', String(action.amount), action.direction === 'up' ? '4' : '5'], { signal })
        }
        return { ok: true }
      } catch {
        return { ok: false, note: 'the desktop did not accept the action' }
      }
    },

    async screenshot(): Promise<Uint8Array> {
      const tool = capture()
      if (!tool) throw new Error('No screen capture program is installed.')
      const folder = mkdtempSync(join(tmpdir(), 'turbollm-screen-'))
      const file = join(folder, 'screen.png')
      try {
        if (tool === 'scrot') await run('scrot', ['-o', file])
        else await run('import', ['-window', 'root', '-silent', file])
        return new Uint8Array(readFileSync(file))
      } finally {
        rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      }
    },

    watchStop: (onPress: () => void) => hotkey.register(onPress),

    release: () => {
      ending.abort()
      ending = new AbortController()
      hotkey.release()
    },
  }
}
