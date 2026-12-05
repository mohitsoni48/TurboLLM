import path from 'node:path'
import { MSYS2_ENVS, WSL_DISTRO_RE } from './shell-ref'
import type { DetectIO, Msys2Env, ResolvedShell, ShellDetection } from './types'

const DETECTION_BUDGET_MS = 4000
const REGISTRY_TIMEOUT_MS = 3000
const LXSS_QUERY = ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', '/s', '/v', 'DistributionName']
const DISTRIBUTION_NAME_LINE = /^\s*DistributionName\s+REG_SZ\s+(.+?)\s*$/
const DOCKER_DESKTOP_PREFIX = 'docker-desktop'

type Probe = (io: DetectIO) => Promise<ShellDetection>

const NOTHING_FOUND: ShellDetection = { shells: [], complete: true }

const PROBES: Probe[] = [findGitBash, findMsys2Environments, findWslDistros, findPowerShells]

/** Lists the shells a Windows machine has, without spawning PowerShell or wsl.exe. Probes run together and the whole
 *  detection gives up after `budgetMs`, returning what has finished, marked incomplete (ADR-459). A probe that fails
 *  finds nothing. */
export async function detectWindowsShells(io: DetectIO, budgetMs = DETECTION_BUDGET_MS): Promise<ShellDetection> {
  const answers: (ShellDetection | undefined)[] = PROBES.map(() => undefined)
  const probing = PROBES.map(async (probe, i) => {
    answers[i] = await probe(io).catch(() => NOTHING_FOUND)
  })
  await withinBudget(Promise.all(probing), budgetMs)
  return {
    shells: answers.flatMap((answer) => answer?.shells ?? []),
    complete: answers.every((answer) => answer?.complete === true),
  }
}

async function withinBudget(work: Promise<unknown>, budgetMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const budget = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs)
  })
  try {
    await Promise.race([work, budget])
  } finally {
    clearTimeout(timer)
  }
}

async function findGitBash(io: DetectIO): Promise<ShellDetection> {
  const installRoots = [io.env.ProgramFiles, io.env['ProgramFiles(x86)'], joinIfSet(io.env.LOCALAPPDATA, 'Programs')]
  const candidates = installRoots.flatMap((root) => joinIfSet(root, 'Git', 'bin', 'bash.exe') ?? [])
  const program = await firstExisting(io, candidates)
  return found(program ? [windowsShell({ ref: 'git-bash', label: 'Git Bash', family: 'posix', program })] : [])
}

async function findMsys2Environments(io: DetectIO): Promise<ShellDetection> {
  const root = await findMsys2Root(io)
  if (!root) return NOTHING_FOUND
  const program = path.win32.join(root, 'usr', 'bin', 'bash.exe')
  const present = await Promise.all(MSYS2_ENVS.map((env) => hasMsys2Environment(io, root, env)))
  return found(MSYS2_ENVS.filter((_, i) => present[i]).map((env) => msys2Shell(root, env, program)))
}

async function findMsys2Root(io: DetectIO): Promise<string | null> {
  const systemDrive = joinIfSet(io.env.SystemDrive, '\\')
  const roots = [
    io.env.MSYS2_ROOT,
    joinIfSet(systemDrive, 'msys64'),
    joinIfSet(systemDrive, 'msys32'),
    joinIfSet(io.env.USERPROFILE, 'scoop', 'apps', 'msys2', 'current'),
  ].flatMap((root) => root ?? [])
  for (const root of roots) {
    if (await io.exists(path.win32.join(root, 'usr', 'bin', 'bash.exe'))) return root
  }
  return null
}

async function hasMsys2Environment(io: DetectIO, root: string, env: Msys2Env): Promise<boolean> {
  if (env === 'msys') return true
  const stat = await io.stat(path.win32.join(root, env, 'bin'))
  return stat?.isDirectory() ?? false
}

function msys2Shell(root: string, env: Msys2Env, program: string): ResolvedShell {
  const label = `MSYS2 ${env.toUpperCase()}`
  return { ...windowsShell({ ref: `msys2:${env}`, label, family: 'msys', program }), msysRoot: root, msysEnv: env }
}

/** A registry query that ran out of time leaves the detection incomplete; a missing Lxss key just means no distros. */
async function findWslDistros(io: DetectIO): Promise<ShellDetection> {
  const program = joinIfSet(io.env.SystemRoot, 'System32', 'wsl.exe')
  if (!program || !(await io.exists(program))) return NOTHING_FOUND
  const lxss = await io.regQuery(LXSS_QUERY, REGISTRY_TIMEOUT_MS)
  const shells = distroNamesIn(lxss.stdout ?? '').map((distro) => wslShell(distro, program))
  return { shells, complete: !lxss.timedOut }
}

function wslShell(distro: string, program: string): ResolvedShell {
  return { ref: `wsl:${distro}`, label: `WSL: ${distro}`, family: 'wsl', os: 'Windows', program, distro }
}

function distroNamesIn(registryOutput: string): string[] {
  return registryOutput
    .split(/\r?\n/)
    .flatMap((line) => DISTRIBUTION_NAME_LINE.exec(line)?.[1] ?? [])
    .filter((name) => !name.toLowerCase().startsWith(DOCKER_DESKTOP_PREFIX) && WSL_DISTRO_RE.test(name))
}

async function findPowerShells(io: DetectIO): Promise<ShellDetection> {
  const shells: ResolvedShell[] = []
  const pwsh = io.resolveExecutable('pwsh.exe')
  if (pwsh) shells.push(powerShell('pwsh', 'PowerShell 7', pwsh, 7))
  const windowsPowerShell = joinIfSet(io.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  if (windowsPowerShell && (await io.exists(windowsPowerShell))) {
    shells.push(powerShell('windows-powershell', 'Windows PowerShell 5.1', windowsPowerShell, 5))
  }
  return found(shells)
}

function found(shells: ResolvedShell[]): ShellDetection {
  return { shells, complete: true }
}

function powerShell(ref: string, label: string, program: string, major: 5 | 7): ResolvedShell {
  return { ...windowsShell({ ref, label, family: 'powershell', program }), powershellMajor: major }
}

function windowsShell(shell: Pick<ResolvedShell, 'ref' | 'label' | 'family' | 'program'>): ResolvedShell {
  return { ...shell, os: 'Windows', detail: shell.program }
}

async function firstExisting(io: DetectIO, candidates: string[]): Promise<string | null> {
  for (const candidate of candidates) {
    if (await io.exists(candidate)) return candidate
  }
  return null
}

function joinIfSet(base: string | undefined, ...parts: string[]): string | undefined {
  return base ? path.win32.join(base, ...parts) : undefined
}
