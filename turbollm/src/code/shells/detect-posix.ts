import path from 'node:path'
import type { ShellOption } from '../../contract/code-shells'
import { osOfPlatform } from './shell-ref'
import type { DetectIO, ResolvedShell, ShellDetection } from './types'

const ETC_SHELLS = '/etc/shells'
const POSIX_SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'mksh'])

interface ListedShell {
  listedPath: string
  realPath: string
}

/** Lists the login shells in /etc/shells that this app can drive, once per real file, and marks $SHELL. A machine with
 *  no /etc/shells (Termux) lists none, which leaves only Automatic (ADR-399). Always complete: nothing here can time out. */
export async function detectPosixShells(io: DetectIO): Promise<ShellDetection> {
  return { shells: await listedShells(io), complete: true }
}

async function listedShells(io: DetectIO): Promise<ResolvedShell[]> {
  const contents = await io.readFile(ETC_SHELLS)
  if (contents === null) return []
  const listed = await executableShells(io, absoluteEntries(contents))
  const loginShell = io.env.SHELL ? await realPathOf(io, io.env.SHELL) : undefined
  const os = osOfPlatform(io.platform)
  return uniqueByRealPath(listed).flatMap((shell) => toResolvedShell(shell, os, loginShell) ?? [])
}

function absoluteEntries(contents: string): string[] {
  return contents
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => path.posix.isAbsolute(line))
}

async function executableShells(io: DetectIO, paths: string[]): Promise<ListedShell[]> {
  const shells = await Promise.all(
    paths.map(async (listedPath) => ((await io.access(listedPath)) ? { listedPath, realPath: await realPathOf(io, listedPath) } : null)),
  )
  return shells.filter((shell): shell is ListedShell => shell !== null)
}

async function realPathOf(io: DetectIO, p: string): Promise<string> {
  return (await io.realpath(p)) ?? p
}

function uniqueByRealPath(shells: ListedShell[]): ListedShell[] {
  const seen = new Set<string>()
  return shells.filter((shell) => {
    if (seen.has(shell.realPath)) return false
    seen.add(shell.realPath)
    return true
  })
}

function toResolvedShell(shell: ListedShell, os: ShellOption['os'], loginShell: string | undefined): ResolvedShell | null {
  const name = path.posix.basename(shell.listedPath)
  const family = familyOf(name)
  if (!family) return null
  const resolved: ResolvedShell = {
    ref: `posix:${shell.listedPath}`,
    label: `${name} (${shell.listedPath})`,
    family,
    os,
    detail: shell.listedPath,
    program: shell.listedPath,
  }
  if (name === 'fish') resolved.nonPosix = true
  if (loginShell === shell.realPath || loginShell === shell.listedPath) resolved.isLoginShell = true
  return resolved
}

function familyOf(name: string): 'posix' | 'powershell' | null {
  if (POSIX_SHELLS.has(name) || name === 'fish') return 'posix'
  if (name === 'pwsh') return 'powershell'
  return null
}
