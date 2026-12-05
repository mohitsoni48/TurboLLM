import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ShellOption, ValidateShellResponse } from '../../contract/code-shells'
import { resolveLikeExec } from '../../util/tether'
import { validateCustomShellPath } from './custom-path'
import { detectPosixShells } from './detect-posix'
import { detectWindowsShells } from './detect-windows'
import { parseShellRef } from './shell-ref'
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

export const AUTO_OPTION: ShellOption = autoOptionFor(process.platform)

export function createShellCatalog(io: Partial<DetectIO> = {}): ShellCatalog {
  return new ShellCatalog({ ...defaultDetectIO(), ...io })
}

interface Detection {
  at: number
  shells: ResolvedShell[]
}

/** The shells this computer has (detected at most once a minute, ADR-459), how to launch one by its ref, and the
 *  check for a custom shell path. Custom shells are validated on every resolve, never cached: the file can go. */
export class ShellCatalog implements ShellCatalogPort {
  private lastDetection: Detection | null = null
  private detecting: Promise<ResolvedShell[]> | null = null

  constructor(private readonly io: DetectIO) {}

  async list(opts: { refresh?: boolean } = {}): Promise<ShellCatalogView> {
    const detected = await this.detectedShells(opts.refresh ?? false)
    return { shells: [autoOptionFor(this.io.platform), ...detected.map(toWireOption)] }
  }

  async resolve(ref: string): Promise<ResolveResult> {
    const parsed = parseShellRef(ref)
    if (!parsed.ok) return { ok: false, code: 'invalid_input', message: parsed.message }
    if (parsed.ref.kind === 'auto') return { ok: true, shell: { ...autoOptionFor(this.io.platform), program: '' } }
    if (parsed.ref.kind === 'custom') return this.resolveCustom(parsed.ref.path)
    const shell = (await this.detectedShells(false)).find((s) => s.ref === ref)
    if (shell) return { ok: true, shell }
    return { ok: false, code: 'shell_unavailable', message: `The shell "${ref}" is not available on this computer.` }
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

  private detectedShells(refresh: boolean): Promise<ResolvedShell[]> {
    if (!refresh && this.lastDetection && this.isFresh(this.lastDetection)) return Promise.resolve(this.lastDetection.shells)
    this.detecting ??= this.detect().finally(() => {
      this.detecting = null
    })
    return this.detecting
  }

  /** Only a complete detection is kept: a partial one would report a present shell as gone for a whole minute. */
  private async detect(): Promise<ResolvedShell[]> {
    const detector = this.io.platform === 'win32' ? detectWindowsShells : detectPosixShells
    const startedAt = this.io.now()
    try {
      const { shells, complete } = await detector(this.io)
      if (complete) this.lastDetection = { at: startedAt, shells }
      return shells
    } catch (e) {
      console.warn(`[shells] detection failed: ${e instanceof Error ? e.message : String(e)}`)
      return []
    }
  }

  private isFresh(detection: Detection): boolean {
    return this.io.now() - detection.at < DETECTION_TTL_MS
  }

  private pathFlavour(): path.PlatformPath {
    return this.io.platform === 'win32' ? path.win32 : path.posix
  }
}

function autoOptionFor(platform: NodeJS.Platform): ShellOption {
  return { ref: 'auto', label: 'Automatic (Git Bash / bash)', family: 'auto', os: osOf(platform) }
}

function osOf(platform: NodeJS.Platform): ShellOption['os'] {
  if (platform === 'win32') return 'Windows'
  return platform === 'darwin' ? 'macOS' : 'Linux'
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
