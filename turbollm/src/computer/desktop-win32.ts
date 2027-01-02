// The Windows screen: the pointer and keyboard through user32, the picture through System.Drawing, and the focused
// window through the desktop itself. Everything runs through Windows PowerShell's own runtime, so nothing has to be
// installed beside TurboLLM. Text from the model and file paths travel in environment variables: never as script
// source, which PowerShell would run and may write to the event log.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type CommandResult, execCommand, onPath, type RunOptions } from './desktop-commands'
import { type Desktop, type DesktopAction, type DesktopObservation, type DesktopResult, type DesktopWindow, typingTimeMs } from './desktop'
import { createStopHotkey } from './desktop-hotkey'

export interface Win32DesktopOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  has?: (file: string) => boolean
  run?: (file: string, args: readonly string[], options?: RunOptions) => Promise<CommandResult>
}

/** The PowerShell that ships with Windows: Windows PowerShell 5.1, then PowerShell 7 when it is the one present. */
export function powershellName(has: (file: string) => boolean): string | null {
  for (const name of ['powershell.exe', 'powershell', 'pwsh.exe', 'pwsh']) if (has(name)) return name
  return null
}

/** Every script stops at the first error, so a refused action is not reported as done, and sees real pixels:
 *  under display scaling Windows otherwise hands back a cropped picture and moves clicks elsewhere. */
const PREAMBLE = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -Name D -Namespace W -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);\'',
  '[void][W.D]::SetProcessDpiAwarenessContext([IntPtr](-4))',
].join('; ')

/** Every call compiles its own declarations first, which alone takes seconds on a busy machine. */
const TIMEOUT_MS = 30_000

/** A script and the values it reads from the environment. */
export interface PowershellCall {
  script: string
  env?: Record<string, string>
}

const USER32 = 'Add-Type -Name U -Namespace W -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, int e);\''

/** The characters SendKeys reads as instructions, each sent inside braces so it is typed as itself. */
const SENDKEYS_SPECIAL = new Set(['+', '^', '%', '~', '(', ')', '{', '}', '[', ']'])

/** Text as SendKeys types it: every special character braced, and each line break an Enter. */
export function sendKeysText(text: string): string {
  let out = ''
  for (const character of text.replace(/\r\n?/g, '\n')) {
    if (character === '\n') out += '{ENTER}'
    else if (SENDKEYS_SPECIAL.has(character)) out += `{${character}}`
    else out += character
  }
  return out
}

const KEY_CODES: Record<string, string> = {
  Return: '{ENTER}', Tab: '{TAB}', Escape: '{ESC}', BackSpace: '{BACKSPACE}', Delete: '{DELETE}',
  Insert: '{INSERT}', Home: '{HOME}', End: '{END}', Up: '{UP}', Down: '{DOWN}', Left: '{LEFT}', Right: '{RIGHT}',
  // SendKeys has no name for the menu key; Shift+F10 opens the same menu.
  Page_Up: '{PGUP}', Page_Down: '{PGDN}', space: ' ', Menu: '+{F10}', Print: '{PRTSC}',
}
const MODIFIER_CODES: Record<string, string> = { ctrl: '^', alt: '%', shift: '+' }

/** A key as SendKeys presses it, or null when it has no Windows form. */
export function sendKeysKey(key: string): string | null {
  const parts = key.split('+')
  const base = parts.pop() ?? ''
  const modifiers = parts.map((part) => MODIFIER_CODES[part]).filter((code): code is string => !!code)
  if (modifiers.length !== parts.length) return null
  const named = KEY_CODES[base] ?? (/^F([1-9]|1[0-2])$/.test(base) ? `{${base.toUpperCase()}}` : /^[a-zA-Z0-9]$/.test(base) ? base : null)
  if (!named) return null
  // A special character under a modifier is braced so SendKeys types it instead of reading it as a modifier.
  const body = modifiers.length > 0 && SENDKEYS_SPECIAL.has(named) ? `{${named}}` : named
  return modifiers.join('') + body
}

/** Reads a top-level window by its handle. No window, and one with no title and no program, has no id. */
const READ_WINDOW = [
  'Add-Type -Name W -Namespace W -MemberDefinition \'[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(long point); [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags); [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n); [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int pid);\'',
  [
    'function Read-Window([IntPtr]$h) {',
    "if ($h -eq [IntPtr]::Zero) { return [pscustomobject]@{ id = ''; title = ''; app = '' } }",
    '$text = New-Object System.Text.StringBuilder 512; [void][W.W]::GetWindowText($h, $text, 512);',
    '$owner = 0; [void][W.W]::GetWindowThreadProcessId($h, [ref]$owner);',
    "$app = try { (Get-Process -Id $owner -ErrorAction Stop).ProcessName } catch { '' };",
    "$id = if ($text.Length -eq 0 -and -not $app) { '' } else { [string]$h };",
    '[pscustomobject]@{ id = $id; title = $text.ToString(); app = [string]$app } }',
  ].join(' '),
  // The point travels packed in one 64-bit value, as the POINT structure is passed.
  'function Window-At([int]$x, [int]$y) { [W.W]::GetAncestor([W.W]::WindowFromPoint(([long]$x -band 0xffffffffL) -bor ([long]$y -shl 32)), 2) }',
].join('; ')

const FORMS = 'Add-Type -AssemblyName System.Windows.Forms'
const VIRTUAL_SCREEN = '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen'
const UTF8_OUTPUT = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8'

/** The window an action's input would reach, as a PowerShell expression. */
function reachedWindow(action: DesktopAction): string {
  if (action.type === 'type' || action.type === 'key') return '[W.W]::GetForegroundWindow()'
  if (action.type === 'scroll') return 'Window-At ([System.Windows.Forms.Cursor]::Position.X) ([System.Windows.Forms.Cursor]::Position.Y)'
  return `Window-At ($b.Left + ${action.x}) ($b.Top + ${action.y})`
}

/** Writes CHANGED and ends the script unless the input would reach the window named in the environment. It runs in
 *  the same script as the input, right before it. */
const CHANGED = 'changed'
const guard = (action: DesktopAction): string => [
  FORMS, VIRTUAL_SCREEN, READ_WINDOW, `$now = Read-Window (${reachedWindow(action)})`,
  "foreach ($name in 'id', 'title', 'app') { if (-not [string]::Equals([string]$now.$name, [string][Environment]::GetEnvironmentVariable(\"TURBOLLM_WINDOW_$name\"), [StringComparison]::Ordinal)) { '" + CHANGED + "'; exit 0 } }",
].join('; ')

const expecting = (window: DesktopWindow | null): Record<string, string> => ({
  TURBOLLM_WINDOW_id: window?.id ?? '', TURBOLLM_WINDOW_title: window?.title ?? '', TURBOLLM_WINDOW_app: window?.app ?? '',
})

/** A point of the picture, moved by where the virtual screen starts: a monitor left of or above the main one
 *  makes that negative. */
const moveTo = (x: number, y: number): string =>
  `if (-not [W.U]::SetCursorPos($b.Left + ${x}, $b.Top + ${y})) { throw 'the pointer could not be moved' }`

const sendKeys = (keys: string): PowershellCall => ({
  script: '[System.Windows.Forms.SendKeys]::SendWait($env:TURBOLLM_KEYS)',
  env: { TURBOLLM_KEYS: keys },
})

/** The PowerShell that carries out one action in the expected window, or null for one Windows has no form for. */
export function powershellFor(action: DesktopAction, expected: DesktopWindow | null): PowershellCall | null {
  const input = inputFor(action)
  return input && {
    script: [PREAMBLE, USER32, guard(action), input.script].join('; '), env: { ...input.env, ...expecting(expected) },
  }
}

function inputFor(action: DesktopAction): PowershellCall | null {
  switch (action.type) {
    case 'click':
      return { script: `${moveTo(action.x, action.y)}; [W.U]::mouse_event(${action.button === 'right' ? 8 : 2},0,0,0,0); [W.U]::mouse_event(${action.button === 'right' ? 16 : 4},0,0,0,0)` }
    case 'double_click':
      return { script: `${moveTo(action.x, action.y)}; 1..2 | ForEach-Object { [W.U]::mouse_event(2,0,0,0,0); [W.U]::mouse_event(4,0,0,0,0); Start-Sleep -Milliseconds 120 }` }
    case 'type': {
      const keys = sendKeysText(action.text)
      return keys ? sendKeys(keys) : null
    }
    case 'key': {
      const keys = sendKeysKey(action.key)
      return keys ? sendKeys(keys) : null
    }
    case 'scroll': {
      const delta = action.direction === 'up' ? 120 : -120
      const times = Math.min(action.amount, 20)
      return { script: `1..${times} | ForEach-Object { [W.U]::mouse_event(0x0800,0,0,${delta},0); Start-Sleep -Milliseconds 60 }` }
    }
  }
}

/** What the screen looks like to the agent, as PowerShell writes it: one line of JSON. */
export const OBSERVE_SCRIPT = [
  PREAMBLE, UTF8_OUTPUT, FORMS, VIRTUAL_SCREEN, READ_WINDOW,
  '$now = Read-Window ([W.W]::GetForegroundWindow())',
  '$p = [System.Windows.Forms.Cursor]::Position',
  '[pscustomobject]@{ x = $p.X - $b.Left; y = $p.Y - $b.Top; width = $b.Width; height = $b.Height; id = $now.id; title = $now.title; app = $now.app } | ConvertTo-Json -Compress',
].join('; ')

/** The window at a point of the picture, as one line of JSON. */
export const windowAtScript = (x: number, y: number): string => [
  PREAMBLE, UTF8_OUTPUT, FORMS, VIRTUAL_SCREEN, READ_WINDOW,
  `Read-Window (Window-At ($b.Left + ${x}) ($b.Top + ${y})) | ConvertTo-Json -Compress`,
].join('; ')

export interface ScreenLine {
  x?: unknown
  y?: unknown
  width?: unknown
  height?: unknown
  id?: unknown
  title?: unknown
  app?: unknown
}

const lastLine = (stdout: string): string => stdout.trim().split('\n').at(-1)?.trim() ?? ''

function screenLine(stdout: string): ScreenLine | null {
  try {
    const value: unknown = JSON.parse(lastLine(stdout))
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

function windowIn(line: ScreenLine): DesktopWindow | null {
  const title = typeof line.title === 'string' ? line.title : ''
  const app = typeof line.app === 'string' ? line.app : ''
  const id = typeof line.id === 'string' && line.id !== '0' ? line.id : ''
  return id && (title || app) ? { id, title, app } : null
}

/** One observation from what PowerShell wrote, or null when it is not a screen reading. */
export function parseObservation(stdout: string): DesktopObservation | null {
  const line = screenLine(stdout)
  if (!line) return null
  const [x, y, width, height] = [line.x, line.y, line.width, line.height].map(Number)
  if (![x, y, width, height].every((value) => Number.isInteger(value)) || width <= 0 || height <= 0) return null
  return { screen: { width, height }, pointer: { x, y }, window: windowIn(line) }
}

/** The picture, as PowerShell writes it: the whole virtual screen to the PNG file named by TURBOLLM_SHOT. */
export const SCREENSHOT_SCRIPT = [
    PREAMBLE,
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen',
    '$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height',
    '$g = [System.Drawing.Graphics]::FromImage($bmp)',
    '$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)',
    '$bmp.Save($env:TURBOLLM_SHOT, [System.Drawing.Imaging.ImageFormat]::Png)',
  '$g.Dispose(); $bmp.Dispose()',
].join('; ')

export function createWin32Desktop(options: Win32DesktopOptions = {}): Desktop {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const has = options.has ?? ((file: string) => onPath(file, env))
  const run = options.run ?? execCommand
  const hotkey = createStopHotkey({ platform, env, has })

  const shell = (): string | null => powershellName(has)

  const unsupported = (): string | null => {
    if (platform !== 'win32') return 'Screen control on Windows is only used there; this machine is not Windows.'
    return shell() ? null : 'Windows PowerShell is needed to control the screen, and it was not found.'
  }

  // Replaced on release, so that ending a run stops whatever is still typing and the next run starts afresh.
  let ending = new AbortController()

  const powershell = async ({ script, env: values }: PowershellCall, extraMs = 0): Promise<CommandResult> => {
    const name = shell()
    if (!name) throw new Error('No PowerShell.')
    return run(name, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      env: { ...env, ...values }, timeoutMs: TIMEOUT_MS + extraMs, signal: ending.signal,
    })
  }

  return {
    unsupported,

    async observe(): Promise<DesktopObservation> {
      const observation = parseObservation((await powershell({ script: OBSERVE_SCRIPT })).stdout)
      if (!observation) throw new Error('The screen could not be read.')
      return observation
    },

    async windowAt(x: number, y: number): Promise<DesktopWindow | null> {
      const line = screenLine((await powershell({ script: windowAtScript(x, y) })).stdout)
      if (!line) throw new Error('The window could not be read.')
      return windowIn(line)
    },

    async act(action: DesktopAction, expected: DesktopWindow | null): Promise<DesktopResult> {
      const call = powershellFor(action, expected)
      if (!call) return { ok: false, note: 'Windows cannot press that key' }
      try {
        const { stdout } = await powershell(call, action.type === 'type' ? typingTimeMs(action.text) : 0)
        return lastLine(stdout) === CHANGED ? { ok: false, changed: true } : { ok: true }
      } catch {
        return { ok: false, note: 'the desktop did not accept the action' }
      }
    },

    async screenshot(): Promise<Uint8Array> {
      const folder = mkdtempSync(join(tmpdir(), 'turbollm-screen-'))
      const file = join(folder, 'screen.png')
      try {
        await powershell({ script: SCREENSHOT_SCRIPT, env: { TURBOLLM_SHOT: file } })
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
