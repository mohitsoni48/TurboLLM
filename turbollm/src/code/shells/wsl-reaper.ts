import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { WSL_DISTRO_RE } from './shell-ref'

// Light module (plan rule 11): only node built-ins, ./shell-ref and ./types. boot.ts and session-release.ts import
// it, so nothing here may reach a launch strategy, robust-bash or pi.
//
// Killing wsl.exe on Windows does not reliably reach the Linux processes behind it, so a WSL command's processes are
// found from inside the distro: by the group whose leader wrote the pidfile, and by the token every descendant
// inherits. The scripts below run for real in a Linux container (scripts/qa); wsl.exe on a real distro is a manual
// check.

/** Tags every process of one WSL command (exported to the command's environment and named in its pidfile). */
export const KILL_TOKEN_RE = /^[0-9a-f]{16}$/

/** argv after the wsl.exe program. Resolves on success, failure or timeout alike. */
export type WslRunner = (wslArgs: string[]) => Promise<void>

const MAX_GROUPS_PER_SCOPE = 64
const WSL_CALL_TIMEOUT_MS = 5000

let runner: WslRunner = runWslExe
const groupsByScope = new Map<string, Map<string, string>>()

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

export function newKillToken(): string {
  return randomBytes(8).toString('hex')
}

/** For tests and the Docker fixture; null restores wsl.exe. */
export function _setWslRunner(r: WslRunner | null): void {
  runner = r ?? runWslExe
}

export function wslKillArgs(distro: string, token: string): string[] {
  const t = requireKillToken(token)
  const pidfile = `/tmp/.turbollm-cmd-${t}`
  const killGroup = `f=${pidfile}; [ -s "$f" ] && kill -KILL -- -"$(cat "$f")" 2>/dev/null`
  return inDistro(requireWslDistro(distro), `${killGroup}; ${sweepCarrying(`-qx 'TURBOLLM_CMD_TOKEN=${t}'`)}; rm -f "$f"`)
}

/** No group kill: the leaders have exited, so their group ids may belong to someone else by now. */
export function wslReleaseArgs(distro: string, tokens: string[]): string[] {
  const valid = tokens.filter(isValidToken)
  const checkedDistro = requireWslDistro(distro)
  if (valid.length === 0) throw new Error('Internal error: no valid WSL kill token to release.')
  const pidfiles = valid.map((t) => `/tmp/.turbollm-cmd-${t}`).join(' ')
  return inDistro(checkedDistro, `${sweepCarrying(`-qxE 'TURBOLLM_CMD_TOKEN=(${valid.join('|')})'`)}; rm -f ${pidfiles}`)
}

export async function killWslGroup(distro: string, token: string): Promise<void> {
  if (!isValidDistro(distro) || !isValidToken(token)) return
  await runQuietly(wslKillArgs(distro, token), `kill a WSL command in ${distro}`)
}

/** Holds a finished command's token so the session's release can end anything it left running. */
export function registerWslGroup(scope: string, distro: string, token: string): void {
  if (!isValidDistro(distro) || !isValidToken(token)) return
  const groups = groupsByScope.get(scope) ?? new Map<string, string>()
  groups.delete(token)
  groups.set(token, distro)
  groupsByScope.set(scope, groups)
  forgetOldestBeyondCap(scope, groups)
}

export async function releaseWslScope(scope: string): Promise<void> {
  const groups = groupsByScope.get(scope)
  groupsByScope.delete(scope)
  if (!groups) return
  const releases = [...tokensByDistro(groups)].map(([distro, tokens]) =>
    runQuietly(wslReleaseArgs(distro, tokens), `release ${scope}'s WSL processes in ${distro}`),
  )
  await Promise.all(releases)
}

export async function releaseAllWslScopes(): Promise<void> {
  await Promise.all([...groupsByScope.keys()].map(releaseWslScope))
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

function forgetOldestBeyondCap(scope: string, groups: Map<string, string>): void {
  if (groups.size <= MAX_GROUPS_PER_SCOPE) return
  const oldest = groups.keys().next().value as string
  groups.delete(oldest)
  console.warn(
    `[wsl-reaper] ${scope} has more than ${MAX_GROUPS_PER_SCOPE} finished WSL commands; the oldest is no longer ` +
      'tracked, so anything it left running will not be ended when the session is released.',
  )
}

function tokensByDistro(groups: Map<string, string>): Map<string, string[]> {
  const byDistro = new Map<string, string[]>()
  for (const [token, distro] of groups) byDistro.set(distro, [...(byDistro.get(distro) ?? []), token])
  return byDistro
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

function isValidToken(token: string): boolean {
  if (KILL_TOKEN_RE.test(token)) return true
  console.warn('[wsl-reaper] ignored a WSL kill token that is not 16 hex digits.')
  return false
}

function isValidDistro(distro: string): boolean {
  if (WSL_DISTRO_RE.test(distro)) return true
  console.warn('[wsl-reaper] ignored a WSL distribution name that is not a plain name.')
  return false
}

