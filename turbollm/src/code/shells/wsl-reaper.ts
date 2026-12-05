import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import { WSL_DISTRO_RE } from './shell-ref'

// Light module (plan rule 11): only node built-ins and ./shell-ref. boot.ts and session-release.ts import it, so
// nothing here may reach a launch strategy, robust-bash or pi.
//
// Killing wsl.exe on Windows does not reliably reach the Linux processes behind it, so a WSL command's processes are
// found from inside the distro: by the group whose leader wrote the pidfile, and by the token every descendant
// inherits. A token starts with its session scope's prefix, so a session's release sweeps every command it ever ran
// with one pattern, however many there were. The scripts below run for real in a Linux container (scripts/qa);
// wsl.exe on a real distro is a manual check.

/** Tags every process of one WSL command (exported to the command's environment and named in its pidfile): the
 *  scope prefix, then 8 random hex digits. */
export const KILL_TOKEN_RE = /^[0-9a-f]{16}$/
export const WSL_TOKEN_VAR = 'TURBOLLM_CMD_TOKEN'

/** argv after the wsl.exe program. Resolves on success, failure or timeout alike. */
export type WslRunner = (wslArgs: string[]) => Promise<void>

const SCOPE_PREFIX_RE = /^[0-9a-f]{8}$/
const WSL_CALL_TIMEOUT_MS = 5000

let runner: WslRunner = runWslExe
const distrosByScope = new Map<string, Set<string>>()

/** Throws: a token is daemon-made, so a bad one is a bug, never something to place in a script. */
export function requireKillToken(token: string): string {
  if (!KILL_TOKEN_RE.test(token)) throw new Error('Internal error: a WSL kill token must be 16 hex digits.')
  return token
}

/** Throws: distro names come from detection, so a bad one is a bug, never something to place on an argv. */
export function requireWslDistro(distro: string | undefined): string {
  if (distro === undefined || !WSL_DISTRO_RE.test(distro)) throw new Error('Internal error: not a plain WSL distribution name.')
  return distro
}

export function newKillToken(scope: string): string {
  return `${scopePrefix(scope)}${randomBytes(4).toString('hex')}`
}

/** The first 8 hex digits of the scope's SHA-256: the part every token of the scope shares. */
export function scopePrefix(scope: string): string {
  return createHash('sha256').update(scope).digest('hex').slice(0, 8)
}

export function wslPidfile(token: string): string {
  return `/tmp/.turbollm-cmd-${token}`
}

/** For tests and the Docker fixture; null restores wsl.exe. */
export function _setWslRunner(r: WslRunner | null): void {
  runner = r ?? runWslExe
}

export function wslKillArgs(distro: string, token: string): string[] {
  const t = requireKillToken(token)
  const killGroup = `f=${wslPidfile(t)}; [ -s "$f" ] && kill -KILL -- -"$(cat "$f")" 2>/dev/null`
  return inDistro(requireWslDistro(distro), `${killGroup}; ${sweepCarrying(`-qx '${WSL_TOKEN_VAR}=${t}'`)}; rm -f "$f"`)
}

/** No group kill: the leaders have exited, so their group ids may belong to someone else by now. */
export function wslReleaseArgs(distro: string, prefix: string): string[] {
  const checkedDistro = requireWslDistro(distro)
  const p = requireScopePrefix(prefix)
  return inDistro(checkedDistro, `${sweepCarrying(`-qxE '${WSL_TOKEN_VAR}=${p}[0-9a-f]{8}'`)}; rm -f ${wslPidfile(p)}*`)
}

export async function killWslGroup(distro: string, token: string): Promise<void> {
  if (!acceptDistroOrWarn(distro) || !acceptTokenOrWarn(token)) return
  await runQuietly(wslKillArgs(distro, token), `kill a WSL command in ${distro}`)
}

/** Notes that the scope ran a command in the distro, so the scope's release can end anything its commands left
 *  running there. */
export function registerWslGroup(scope: string, distro: string): void {
  if (!acceptDistroOrWarn(distro)) return
  const distros = distrosByScope.get(scope) ?? new Set<string>()
  distros.add(distro)
  distrosByScope.set(scope, distros)
}

export async function releaseWslScope(scope: string): Promise<void> {
  const distros = distrosByScope.get(scope)
  distrosByScope.delete(scope)
  if (!distros) return
  const prefix = scopePrefix(scope)
  const releases = [...distros].map((distro) =>
    runQuietly(wslReleaseArgs(distro, prefix), `release ${scope}'s WSL processes in ${distro}`),
  )
  await Promise.all(releases)
}

export async function releaseAllWslScopes(): Promise<void> {
  await Promise.all([...distrosByScope.keys()].map(releaseWslScope))
}

function requireScopePrefix(prefix: string): string {
  if (!SCOPE_PREFIX_RE.test(prefix)) throw new Error('Internal error: a WSL scope prefix must be 8 hex digits.')
  return prefix
}

function inDistro(distro: string, script: string): string[] {
  return ['-d', distro, '--exec', 'sh', '-c', script]
}

function sweepCarrying(grepArgs: string): string {
  return (
    `for d in /proc/[0-9]*; do tr '\\0' '\\n' <"$d/environ" 2>/dev/null | grep ${grepArgs} ` +
    `&& kill -KILL "\${d#/proc/}" 2>/dev/null; done`
  )
}

async function runQuietly(wslArgs: string[], purpose: string): Promise<void> {
  try {
    await runner(wslArgs)
  } catch (err) {
    console.warn(`[wsl-reaper] could not ${purpose}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function runWslExe(wslArgs: string[]): Promise<void> {
  const systemRoot = process.env.SystemRoot
  if (!systemRoot) return Promise.reject(new Error('SystemRoot is not set, so wsl.exe cannot be found.'))
  const wslExe = path.win32.join(systemRoot, 'System32', 'wsl.exe')
  return new Promise((resolve) => {
    execFile(wslExe, wslArgs, { timeout: WSL_CALL_TIMEOUT_MS, windowsHide: true }, () => resolve())
  })
}

function acceptTokenOrWarn(token: string): boolean {
  if (KILL_TOKEN_RE.test(token)) return true
  console.warn('[wsl-reaper] ignored a WSL kill token that is not 16 hex digits.')
  return false
}

function acceptDistroOrWarn(distro: string): boolean {
  if (WSL_DISTRO_RE.test(distro)) return true
  console.warn('[wsl-reaper] ignored a WSL distribution name that is not a plain name.')
  return false
}
