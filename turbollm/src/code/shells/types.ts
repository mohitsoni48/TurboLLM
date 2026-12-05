import type { ShellFamily, ShellOption, ValidateShellResponse } from '../../contract/code-shells'

export type Msys2Env = 'msys' | 'ucrt64' | 'clang64' | 'clangarm64' | 'mingw64' | 'mingw32' | 'clang32'

export type ParsedShellRef =
  | { kind: 'auto' }
  | { kind: 'git-bash' }
  | { kind: 'msys2'; env: Msys2Env }
  | { kind: 'wsl'; distro: string }
  | { kind: 'pwsh' }
  | { kind: 'windows-powershell' }
  | { kind: 'posix'; path: string }
  | { kind: 'custom'; path: string }

/** A detected or validated shell, with what launching it needs. Daemon-internal: routes send only the ShellOption fields. */
export interface ResolvedShell extends ShellOption {
  /** Absolute path of the executable to spawn ('' for auto). */
  program: string
  msysEnv?: Msys2Env
  distro?: string
  /** fish */
  nonPosix?: boolean
  /** For the tool description. */
  powershellMajor?: 5 | 7
}

export interface BuiltCommand {
  program: string
  args: string[]
  stdinPayload?: string
  env?: Record<string, string>
  spawnCwd: string
  killToken?: string
}

export interface ShellLaunchSpec {
  ref: string
  family: ShellFamily
  /** Resolved at exec time (auto calls getShellConfig() then; the others are fixed). `scope` is the session scope the
   *  command is held under (session-release.ts). */
  build(command: string, cwd: string, gate: boolean, scope: string): BuiltCommand
  /** Runs after the verified Windows/POSIX kill. */
  onKill?(killToken: string | undefined, scope: string): Promise<void>
  /** Registers leftover groups for release. */
  afterExit?(killToken: string | undefined, scope: string): void
  describe: {
    label: string
    os: 'Windows' | 'Linux' | 'macOS'
    pathStyle: 'windows' | 'posix-msys' | 'linux'
    note?: string
  } | null
}

export interface DetectIO {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  exists(p: string): Promise<boolean>
  stat(p: string): Promise<{ isFile(): boolean; isDirectory(): boolean } | null>
  readFile(p: string): Promise<string | null>
  /** X_OK */
  access(p: string): Promise<boolean>
  realpath(p: string): Promise<string | null>
  regQuery(args: string[], timeoutMs: number): Promise<RegistryAnswer>
  /** resolveLikeExec (util/tether.ts) */
  resolveExecutable(name: string): string | null
  now(): number
}

/** reg.exe's stdout (null when it failed), and whether it failed by running out of time rather than finding no key. */
export interface RegistryAnswer {
  stdout: string | null
  timedOut: boolean
}

/** What a detector found. Incomplete when a probe ran out of time: the list may be missing shells that are there. */
export interface ShellDetection {
  shells: ResolvedShell[]
  complete: boolean
}

/** `shell_detection_incomplete` is retryable: detection ran out of time and no complete one says whether the shell
 *  is here. It never means the shell has gone. */
export type ResolveRefusalCode = 'invalid_input' | 'shell_unavailable' | 'shell_detection_incomplete'

export type ResolveResult =
  | { ok: true; shell: ResolvedShell }
  | { ok: false; code: ResolveRefusalCode; message: string }

export interface ShellCatalogView {
  shells: ShellOption[]
}

/** What Deps.shells is. ShellCatalog (Lane A) implements it; tests may fake it. */
export interface ShellCatalogPort {
  list(opts?: { refresh?: boolean }): Promise<ShellCatalogView>
  resolve(ref: string): Promise<ResolveResult>
  validateCustom(path: string): Promise<ValidateShellResponse>
  /** Label from the last cached detection, or undefined. Never starts a detection (sidebar rows call it). */
  cachedLabel(ref: string): string | undefined
}
