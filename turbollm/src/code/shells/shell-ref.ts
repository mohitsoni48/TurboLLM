import path from 'node:path'
import type { ShellOption } from '../../contract/code-shells'
import type { Msys2Env, ParsedShellRef } from './types'

/** The persisted name of a session's shell (architecture 2.2), e.g. 'auto', 'wsl:Arch', 'custom:C:\tools\bash.exe'. */
export type ShellRef = string

export const SHELL_REF_MAX = 1024
export const MSYS2_ENVS: readonly Msys2Env[] = ['msys', 'ucrt64', 'clang64', 'clangarm64', 'mingw64', 'mingw32', 'clang32']
export const WSL_DISTRO_RE = /^[A-Za-z0-9._-]{1,64}$/

type ParseResult = { ok: true; ref: ParsedShellRef } | { ok: false; message: string }
type PathShape =
  | { ok: true; family: 'posix' | 'powershell' }
  | { ok: false; code: 'not_absolute' | 'unsupported_shell'; message: string }

const CUSTOM_PATH_MAX = 1024
const BARE_REFS: Record<string, ParsedShellRef> = {
  auto: { kind: 'auto' },
  'git-bash': { kind: 'git-bash' },
  pwsh: { kind: 'pwsh' },
  'windows-powershell': { kind: 'windows-powershell' },
}
const POSIX_FAMILY_SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'mksh', 'fish'])
const POWERSHELL_SHELLS = new Set(['pwsh', 'powershell'])
const WINDOWS_SYSTEM_FOLDERS = new Set(['system32', 'syswow64'])
const USE_WSL_ENTRY = 'This starts WSL rather than a shell: use the WSL entry in the shell list instead.'

export function parseShellRef(raw: unknown): ParseResult {
  if (typeof raw !== 'string') return refuse('A shell name must be text.')
  if (raw.length > SHELL_REF_MAX || raw.includes('\0')) return refuse('That shell name is too long or has a NUL character.')
  const bare = BARE_REFS[raw]
  if (bare) return { ok: true, ref: bare }
  return parsePrefixedRef(raw)
}

export function formatShellRef(p: ParsedShellRef): ShellRef {
  switch (p.kind) {
    case 'msys2':
      return `msys2:${p.env}`
    case 'wsl':
      return `wsl:${p.distro}`
    case 'posix':
    case 'custom':
      return `${p.kind}:${p.path}`
    default:
      return p.kind
  }
}

/** A user-picked program path, which only the host may choose (architecture §3.4). */
export function isCustomShellRef(ref: ShellRef): boolean {
  return ref.startsWith('custom:')
}

export function osOfPlatform(platform: NodeJS.Platform): ShellOption['os'] {
  if (platform === 'win32') return 'Windows'
  return platform === 'darwin' ? 'macOS' : 'Linux'
}

/** The family of a shell program by its lower-case name (no extension), or undefined for one this app cannot drive. */
export function shellFamilyByName(name: string): 'posix' | 'powershell' | undefined {
  if (POWERSHELL_SHELLS.has(name)) return 'powershell'
  if (POSIX_FAMILY_SHELLS.has(name)) return 'posix'
  return undefined
}

/** Sync, no fs: architecture 3.3 steps 1, 3 (extension) and 4 (basename allow-list and refusals). */
export function checkCustomShellPathShape(p: string, platform: NodeJS.Platform): PathShape {
  if (p.length > CUSTOM_PATH_MAX || p.includes('\0')) {
    return notAbsolute('The path must be at most 1024 characters long, with no NUL character.')
  }
  if (!isAbsoluteOn(platform, p)) return notAbsolute('Enter the full path of the shell, starting from the drive or root.')
  return platform === 'win32' ? windowsShellShape(p) : shellFamilyOf(path.posix.basename(p).toLowerCase())
}

function parsePrefixedRef(raw: string): ParseResult {
  const colon = raw.indexOf(':')
  if (colon < 0) return refuse(`"${raw}" is not a shell this app knows.`)
  const prefix = raw.slice(0, colon)
  const rest = raw.slice(colon + 1)
  if (prefix === 'msys2') return parseMsys2(rest)
  if (prefix === 'wsl') return parseWsl(rest)
  if (prefix === 'posix') return parsePathRef('posix', rest, path.posix.isAbsolute(rest))
  if (prefix === 'custom') return parsePathRef('custom', rest, path.posix.isAbsolute(rest) || path.win32.isAbsolute(rest))
  return refuse(`"${raw}" is not a shell this app knows.`)
}

function parseMsys2(env: string): ParseResult {
  const known = MSYS2_ENVS.find((e) => e === env)
  return known ? { ok: true, ref: { kind: 'msys2', env: known } } : refuse(`"${env}" is not an MSYS2 environment.`)
}

function parseWsl(distro: string): ParseResult {
  if (WSL_DISTRO_RE.test(distro)) return { ok: true, ref: { kind: 'wsl', distro } }
  return refuse('A WSL distribution name is 1 to 64 letters, digits, dots, dashes or underscores.')
}

function parsePathRef(kind: 'posix' | 'custom', shellPath: string, absolute: boolean): ParseResult {
  return absolute ? { ok: true, ref: { kind, path: shellPath } } : refuse('A shell path must be a full path.')
}

/** On Windows a path must name its drive or share: a rooted path with no drive ('\x' or '/x') depends on the current drive. */
function isAbsoluteOn(platform: NodeJS.Platform, p: string): boolean {
  if (platform !== 'win32') return path.posix.isAbsolute(p)
  return /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p)
}

function windowsShellShape(p: string): PathShape {
  const extension = path.win32.extname(p).toLowerCase()
  if (extension !== '.exe') return unsupported('On Windows a shell must be an .exe file. Batch files and scripts cannot be used.')
  const name = path.win32.basename(p, path.win32.extname(p)).toLowerCase()
  if (name === 'wsl' || (name === 'bash' && isInWindowsSystemFolder(p))) return unsupported(USE_WSL_ENTRY)
  return shellFamilyOf(name)
}

function isInWindowsSystemFolder(p: string): boolean {
  return WINDOWS_SYSTEM_FOLDERS.has(path.win32.basename(path.win32.dirname(p)).toLowerCase())
}

function shellFamilyOf(name: string): PathShape {
  const family = shellFamilyByName(name)
  if (family) return { ok: true, family }
  return unsupported('Only bash, sh, dash, zsh, ksh, mksh, fish, pwsh and powershell can be used as the shell.')
}

function refuse(message: string): ParseResult {
  return { ok: false, message }
}

function notAbsolute(message: string): PathShape {
  return { ok: false, code: 'not_absolute', message }
}

function unsupported(message: string): PathShape {
  return { ok: false, code: 'unsupported_shell', message }
}
