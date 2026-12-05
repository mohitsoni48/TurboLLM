import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ShellOption, ValidateShellResponse } from '../../contract/code-shells'
import { resolveLikeExec } from '../../util/tether'
import { validateCustomShellPath } from './custom-path'
import { detectPosixShells } from './detect-posix'
import { detectWindowsShells } from './detect-windows'
import { osOfPlatform, parseShellRef } from './shell-ref'
import type {
  DetectIO,
  RegistryAnswer,
  ResolvedShell,
  ResolveResult,
  ShellCatalogPort,
  ShellCatalogView,
} from './types'

// A light module (plan rule 11): boot.ts imports it, so it must never reach a launch strategy or pi.

const DETECTION_TTL_MS = 60_000
const INCOMPLETE_DETECTION_BACKOFF_MS = 5_000

export const AUTO_OPTION: ShellOption = autoOptionFor(process.platform)

export const SHELL_DETECTION_INCOMPLETE_MESSAGE = 'Shell detection timed out; try again.'

export function shellNotAvailableMessage(ref: string): string {
  return `The shell "${ref}" is not available on this computer.`
}

export function createShellCatalog(io: Partial<DetectIO> = {}): ShellCatalog {
  return new ShellCatalog({ ...defaultDetectIO(), ...io })
}

interface Detection {
  at: number
  shells: ResolvedShell[]
  complete: boolean
}

/** The shells this computer has (detected at most once a minute, ADR-459), how to launch one by its ref, and the
 *  check for a custom shell path. Custom shells are validated on every resolve, never cached: the file can go.
 *  A detection that ran out of time is reused for a short backoff only, and never makes a shell the last complete
 *  detection listed look gone. */
export class ShellCatalog implements ShellCatalogPort {
  private lastDetection: Detection | null = null
  private lastIncompleteDetection: Detection | null = null
  private detecting: Promise<Detection> | null = null

  constructor(private readonly io: DetectIO) {}

  async list(opts: { refresh?: boolean } = {}): Promise<ShellCatalogView> {
    const { shells } = await this.currentDetection(opts.refresh ?? false)
    return { shells: [autoOptionFor(this.io.platform), ...shells.map(toWireOption)] }
  }

  async resolve(ref: string): Promise<ResolveResult> {
    const parsed = parseShellRef(ref)
    if (!parsed.ok) return { ok: false, code: 'invalid_input', message: parsed.message }
    if (parsed.ref.kind === 'auto') return { ok: true, shell: { ...autoOptionFor(this.io.platform), program: '' } }
    if (parsed.ref.kind === 'custom') return this.resolveCustom(parsed.ref.path)
    return this.resolveDetected(ref)
  }

  async validateCustom(shellPath: string): Promise<ValidateShellResponse> {
    const result = await validateCustomShellPath(shellPath, this.io)
    return result.ok ? { ok: true, option: toWireOption(result.option) } : result
  }

  cachedLabel(ref: string): string | undefined {
    if (ref === 'auto') return 'Automatic'
    const parsed = parseShellRef(ref)
    if (parsed.ok && parsed.ref.kind === 'custom') return this.pathFlavour().basename(parsed.ref.path)
    return this.lastDetection?.shells.find((s) => s.ref === ref)?.label
  }

  private async resolveCustom(shellPath: string): Promise<ResolveResult> {
    const result = await validateCustomShellPath(shellPath, this.io)
    if (result.ok) return { ok: true, shell: result.option }
    return { ok: false, code: 'shell_unavailable', message: result.message }
  }

  /** A detection that ran out of time cannot say a shell is gone: the last complete detection, however old, answers
   *  for it, and with none to ask the refusal is a retryable one. */
  private async resolveDetected(ref: string): Promise<ResolveResult> {
    const detection = await this.currentDetection(false)
    const shell = findShell(detection, ref) ?? (detection.complete ? undefined : findShell(this.lastDetection, ref))
    if (shell) return { ok: true, shell }
    if (!detection.complete) return { ok: false, code: 'shell_detection_incomplete', message: SHELL_DETECTION_INCOMPLETE_MESSAGE }
    return { ok: false, code: 'shell_unavailable', message: shellNotAvailableMessage(ref) }
  }

  private currentDetection(refresh: boolean): Promise<Detection> {
    const reusable = refresh ? null : this.reusableDetection()
    if (reusable) return Promise.resolve(reusable)
    this.detecting ??= this.detect().finally(() => {
      this.detecting = null
    })
    return this.detecting
  }

  private reusableDetection(): Detection | null {
    if (this.lastDetection && this.isYoungerThan(this.lastDetection, DETECTION_TTL_MS)) return this.lastDetection
    const incomplete = this.lastIncompleteDetection
    if (incomplete && this.isYoungerThan(incomplete, INCOMPLETE_DETECTION_BACKOFF_MS)) return incomplete
    return null
  }

  /** A complete detection is kept for a minute and stays the fallback after that; an incomplete one is kept only for
   *  the backoff, so a slow registry is not asked again on every call. A failed detection is kept for neither. */
  private async detect(): Promise<Detection> {
    const detector = this.io.platform === 'win32' ? detectWindowsShells : detectPosixShells
    const startedAt = this.io.now()
    try {
      const { shells, complete } = await detector(this.io)
      const detection = { at: startedAt, shells, complete }
      if (complete) this.lastDetection = detection
      else this.lastIncompleteDetection = detection
      return detection
    } catch (e) {
      console.warn(`[shells] detection failed: ${e instanceof Error ? e.message : String(e)}`)
      return { at: startedAt, shells: [], complete: false }
    }
  }

  private isYoungerThan(detection: Detection, ageMs: number): boolean {
    return this.io.now() - detection.at < ageMs
  }

  private pathFlavour(): path.PlatformPath {
    return this.io.platform === 'win32' ? path.win32 : path.posix
  }
}

function findShell(detection: Detection | null, ref: string): ResolvedShell | undefined {
  return detection?.shells.find((s) => s.ref === ref)
}

function autoOptionFor(platform: NodeJS.Platform): ShellOption {
  return { ref: 'auto', label: 'Automatic (Git Bash / bash)', family: 'auto', os: osOfPlatform(platform) }
}

function toWireOption(shell: ResolvedShell): ShellOption {
  const option: ShellOption = { ref: shell.ref, label: shell.label, family: shell.family, os: shell.os }
  if (shell.detail !== undefined) option.detail = shell.detail
  if (shell.isLoginShell !== undefined) option.isLoginShell = shell.isLoginShell
  return option
}

function defaultDetectIO(): DetectIO {
  return {
    platform: process.platform,
    env: process.env,
    exists: (p) => access(p).then(succeeded, failed),
    stat: (p) => stat(p).catch(() => null),
    readFile: (p) => readFile(p, 'utf8').catch(() => null),
    access: (p) => access(p, constants.X_OK).then(succeeded, failed),
    realpath: (p) => realpath(p).catch(() => null),
    regQuery: queryRegistry,
    resolveExecutable: (name) => resolveLikeExec(name),
    now: () => Date.now(),
  }
}

function queryRegistry(args: string[], timeoutMs: number): Promise<RegistryAnswer> {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      const timedOut = error !== null && (error.killed === true || error.signal != null)
      resolve({ stdout: error ? null : stdout, timedOut })
    })
  })
}

function succeeded(): boolean {
  return true
}

function failed(): boolean {
  return false
}
