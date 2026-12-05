import path from 'node:path'
import { parseShellRef } from './shell-ref'
import type { ShellLaunchSpec } from './types'

/** Every chosen-shell description carries it (G-4): the file tools refuse drive-less rooted paths on Windows
 *  (containment.ts), so a model that hands them a shell-style path would loop on the refusal. */
export const FILE_TOOLS_SENTENCE =
  'Paths in commands are for this shell only: the read, edit, write, grep, find and ls tools take paths relative to the repository root (for example src/main.c), never /mnt/..., /d/... or C:\\... paths.'

const LONG_BUILDS = 'Long builds are fine: omit timeout or set it generously, and do not re-run a command just because it is slow.'
/** Where pi's own text about output limits starts: kept verbatim so its limits are never restated here. */
const PI_TAIL_START = 'Output is truncated'
const POWERSHELL_COMMAND_TEXT = 'PowerShell command to execute'

type Description = NonNullable<ShellLaunchSpec['describe']>

/** The bash tool's description for a chosen shell, or null to keep pi's text: for Automatic (R-5), and when pi's
 *  description no longer has the truncation sentence this builds on. The tool stays named bash (ADR-151, ADR-269). */
export function describeBashTool(spec: ShellLaunchSpec, repoRoot: string, piDescription: string): string | null {
  const tailAt = piDescription.indexOf(PI_TAIL_START)
  if (spec.describe === null || tailAt < 0) return null
  const opening = openingFor(spec, spec.describe, repoRoot)
  return sentences(...opening, FILE_TOOLS_SENTENCE, LONG_BUILDS, piDescription.slice(tailAt))
}

/** A copy of pi's bash tool described for the session's shell; the passed tool is never changed. Only PowerShell also
 *  rewords the command parameter (G-7), and every other family keeps the very same parameters object. */
export function withShellDescription<T extends { description: string }>(tool: T, spec: ShellLaunchSpec, repoRoot: string): T {
  const description = describeBashTool(spec, repoRoot, tool.description) ?? tool.description
  const described = { ...tool, description }
  return spec.family === 'powershell' ? withPowerShellCommandText(described) : described
}

/** A Windows path as WSL sees it, for the description only (spawning lets wsl.exe --cd translate). */
export function toWslLinuxPath(winPath: string): string {
  const drive = /^([A-Za-z]):[\\/]*(.*)$/.exec(winPath)
  if (drive) return trimTrailingSlash(`/mnt/${drive[1].toLowerCase()}/${toSlashes(drive[2])}`)
  const distroShare = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i.exec(winPath)
  if (distroShare) return toSlashes(distroShare[1] ?? '/') || '/'
  return toSlashes(winPath)
}

function openingFor(spec: ShellLaunchSpec, describe: Description, repoRoot: string): string[] {
  switch (spec.family) {
    case 'wsl':
      return wslOpening(spec.ref, repoRoot)
    case 'msys':
      return [`Execute a command in ${describe.label} bash on Windows.`, 'Paths in commands look like /d/repo.', describe.note ?? '']
    case 'powershell':
      return [
        `Execute a ${describe.label} command on ${describe.os}.`,
        'Use PowerShell syntax, not bash, even though this tool is named bash.',
        describe.pathStyle === 'windows' ? 'Paths look like D:\\repo.' : 'Paths look like /home/you/repo.',
      ]
    default:
      return posixOpening(spec.ref, describe)
  }
}

function wslOpening(ref: string, repoRoot: string): string[] {
  const parsed = parseShellRef(ref)
  const distro = parsed.ok && parsed.ref.kind === 'wsl' ? parsed.ref.distro : ref
  return [
    `Execute a command in WSL (${distro}) with bash.`,
    'It runs on Linux: use Linux paths in commands.',
    `This repository is at ${toWslLinuxPath(repoRoot)}.`,
    'You are already inside Linux. Never call wsl.exe, powershell or cmd.',
  ]
}

function posixOpening(ref: string, describe: Description): string[] {
  if (describe.os === 'Windows') {
    return [`Execute a command in ${describe.label} on Windows (POSIX syntax, paths like /d/repo in commands).`]
  }
  return [`Execute a command in ${programName(ref, describe.label)} on ${describe.os}.`, describe.note ?? '']
}

function programName(ref: string, label: string): string {
  const parsed = parseShellRef(ref)
  if (!parsed.ok || (parsed.ref.kind !== 'posix' && parsed.ref.kind !== 'custom')) return label
  return path.posix.basename(parsed.ref.path)
}

function withPowerShellCommandText<T>(tool: T & { parameters?: unknown }): T {
  const parameters = tool.parameters as { properties?: { command?: object } } | undefined
  const properties = parameters?.properties
  const command = properties?.command
  if (!parameters || !properties || !command) return tool
  const reworded = copyWith(command, { description: POWERSHELL_COMMAND_TEXT })
  return { ...tool, parameters: copyWith(parameters, { properties: copyWith(properties, { command: reworded }) }) }
}

/** A copy that keeps every own key, symbols and TypeBox's non-enumerable markers included (a spread drops the
 *  latter), with `changes` set on top. */
function copyWith<T extends object>(original: T, changes: Record<string, unknown>): T {
  const copy = Object.create(Object.getPrototypeOf(original), Object.getOwnPropertyDescriptors(original))
  return Object.assign(copy, changes)
}

function sentences(...parts: string[]): string {
  return parts.filter((part) => part !== '').join(' ')
}

function toSlashes(p: string): string {
  return p.replace(/\\/g, '/')
}

function trimTrailingSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p
}
