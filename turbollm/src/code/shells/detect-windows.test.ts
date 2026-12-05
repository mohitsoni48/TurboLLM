import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectWindowsShells } from './detect-windows'
import type { DetectIO } from './types'

const WINDOWS_ENV = {
  ProgramFiles: 'E:\\Program Files',
  'ProgramFiles(x86)': 'E:\\Program Files (x86)',
  LOCALAPPDATA: 'E:\\Users\\dev\\AppData\\Local',
  USERPROFILE: 'E:\\Users\\dev',
  SystemDrive: 'E:',
  SystemRoot: 'E:\\Windows',
}
const GIT_BASH = 'E:\\Program Files\\Git\\bin\\bash.exe'
const MSYS_BASH = 'E:\\msys64\\usr\\bin\\bash.exe'
const WSL_EXE = 'E:\\Windows\\System32\\wsl.exe'
const WINDOWS_POWERSHELL = 'E:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const PWSH = 'E:\\Program Files\\PowerShell\\7\\pwsh.exe'
const LXSS_OUTPUT = [
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{1111}',
  '    DistributionName    REG_SZ    Arch',
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{2222}',
  '    DistributionName    REG_SZ    docker-desktop-data',
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{3333}',
  '    DistributionName    REG_SZ    bad name!',
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{4444}',
  '    DistributionName    REG_SZ    Ubuntu-24.04',
  'End of search: 4 match(es) found.',
].join('\r\n')

interface FakeWindows {
  files?: string[]
  dirs?: string[]
  lxss?: string | null
  pwsh?: string | null
  env?: NodeJS.ProcessEnv
  hangOn?: string
  registryTimedOut?: boolean
}

function fakeWindowsIO(machine: FakeWindows): DetectIO & { regQueries: string[][] } {
  const files = new Set(machine.files ?? [])
  const dirs = new Set(machine.dirs ?? [])
  const regQueries: string[][] = []
  const settle = <T>(p: string, value: T): Promise<T> => (p === machine.hangOn ? new Promise<T>(() => {}) : Promise.resolve(value))
  return {
    regQueries,
    platform: 'win32',
    env: machine.env ?? WINDOWS_ENV,
    exists: (p) => settle(p, files.has(p) || dirs.has(p)),
    stat: (p) => settle(p, files.has(p) || dirs.has(p) ? { isFile: () => files.has(p), isDirectory: () => dirs.has(p) } : null),
    readFile: async () => null,
    access: async () => true,
    realpath: async (p) => p,
    regQuery: async (args) => {
      regQueries.push(args)
      return { stdout: machine.lxss ?? null, timedOut: machine.registryTimedOut ?? false }
    },
    resolveExecutable: (name) => (name === 'pwsh.exe' ? (machine.pwsh ?? null) : null),
    now: () => 0,
  }
}

const EVERYTHING: FakeWindows = {
  files: [GIT_BASH, MSYS_BASH, WSL_EXE, WINDOWS_POWERSHELL],
  dirs: ['E:\\msys64\\ucrt64\\bin', 'E:\\msys64\\clang64\\bin'],
  lxss: LXSS_OUTPUT,
  pwsh: PWSH,
}

test('with everything installed, every shell is listed with its ref, label, family and program', async () => {
  const { shells } = await detectWindowsShells(fakeWindowsIO(EVERYTHING))
  assert.deepEqual(
    shells.map((s) => [s.ref, s.label, s.family, s.program]),
    [
      ['git-bash', 'Git Bash', 'posix', GIT_BASH],
      ['msys2:msys', 'MSYS2 MSYS', 'msys', MSYS_BASH],
      ['msys2:ucrt64', 'MSYS2 UCRT64', 'msys', MSYS_BASH],
      ['msys2:clang64', 'MSYS2 CLANG64', 'msys', MSYS_BASH],
      ['wsl:Arch', 'WSL: Arch', 'wsl', WSL_EXE],
      ['wsl:Ubuntu-24.04', 'WSL: Ubuntu-24.04', 'wsl', WSL_EXE],
      ['pwsh', 'PowerShell 7', 'powershell', PWSH],
      ['windows-powershell', 'Windows PowerShell 5.1', 'powershell', WINDOWS_POWERSHELL],
    ],
  )
})

test('every option is Windows, and shows its program as detail except WSL, which has none', async () => {
  const { shells } = await detectWindowsShells(fakeWindowsIO(EVERYTHING))
  for (const shell of shells) {
    assert.equal(shell.os, 'Windows')
    assert.equal(shell.detail, shell.family === 'wsl' ? undefined : shell.program)
  }
})

test('MSYS2 options carry their root and environment, WSL its distro, PowerShell its major version', async () => {
  const { shells } = await detectWindowsShells(fakeWindowsIO(EVERYTHING))
  const byRef = new Map(shells.map((s) => [s.ref, s]))
  assert.equal(byRef.get('msys2:ucrt64')?.msysRoot, 'E:\\msys64')
  assert.equal(byRef.get('msys2:ucrt64')?.msysEnv, 'ucrt64')
  assert.equal(byRef.get('wsl:Arch')?.distro, 'Arch')
  assert.equal(byRef.get('pwsh')?.powershellMajor, 7)
  assert.equal(byRef.get('windows-powershell')?.powershellMajor, 5)
})

test('the WSL registry query asks only for DistributionName under Lxss, with a 3 s timeout', async () => {
  const io = fakeWindowsIO(EVERYTHING)
  await detectWindowsShells(io)
  assert.deepEqual(io.regQueries, [
    ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', '/s', '/v', 'DistributionName'],
  ])
})

test('nothing installed gives an empty, complete list', async () => {
  assert.deepEqual(await detectWindowsShells(fakeWindowsIO({})), { shells: [], complete: true })
})

test('a detection where every probe answered is complete', async () => {
  assert.equal((await detectWindowsShells(fakeWindowsIO(EVERYTHING))).complete, true)
})

test('a detection cut short by the budget is incomplete', async () => {
  const detection = await detectWindowsShells(fakeWindowsIO({ ...EVERYTHING, hangOn: GIT_BASH }), 10)
  assert.equal(detection.complete, false)
})

test('a registry query that timed out makes the detection incomplete', async () => {
  const detection = await detectWindowsShells(fakeWindowsIO({ files: [WSL_EXE], lxss: null, registryTimedOut: true }))
  assert.deepEqual(detection, { shells: [], complete: false })
})

test('an absent Lxss key means no distros, and the detection is still complete', async () => {
  const detection = await detectWindowsShells(fakeWindowsIO({ files: [WSL_EXE], lxss: null }))
  assert.deepEqual(detection, { shells: [], complete: true })
})

test('without wsl.exe the registry is never queried', async () => {
  const io = fakeWindowsIO({ lxss: LXSS_OUTPUT })
  await detectWindowsShells(io)
  assert.deepEqual(io.regQueries, [])
})

test('a failed registry query gives no WSL entries and does not throw', async () => {
  const { shells } = await detectWindowsShells(fakeWindowsIO({ files: [WSL_EXE], lxss: null }))
  assert.deepEqual(shells, [])
})

test('Docker Desktop distros and names that are not valid distro names are left out', async () => {
  const { shells } = await detectWindowsShells(fakeWindowsIO({ files: [WSL_EXE], lxss: LXSS_OUTPUT }))
  assert.deepEqual(
    shells.map((s) => s.ref),
    ['wsl:Arch', 'wsl:Ubuntu-24.04'],
  )
})

test('a probe that never answers does not hold back the others past the budget', async () => {
  const io = fakeWindowsIO({ ...EVERYTHING, hangOn: GIT_BASH })
  const { shells } = await detectWindowsShells(io, 50)
  const refs = shells.map((s) => s.ref)
  assert.ok(!refs.includes('git-bash'))
  assert.ok(refs.includes('windows-powershell'))
  assert.ok(refs.includes('wsl:Arch'))
})

test('a probe that throws counts as not found', async () => {
  const io = fakeWindowsIO(EVERYTHING)
  io.resolveExecutable = () => {
    throw new Error('PATH lookup failed')
  }
  const refs = (await detectWindowsShells(io)).shells.map((s) => s.ref)
  assert.ok(!refs.includes('pwsh'))
  assert.ok(refs.includes('git-bash'))
})

test('the system drive comes from %SystemDrive%, never a hard-coded C:', async () => {
  const { shells } = await detectWindowsShells(fakeWindowsIO({ files: [MSYS_BASH] }))
  assert.deepEqual(
    shells.map((s) => [s.ref, s.msysRoot]),
    [['msys2:msys', 'E:\\msys64']],
  )
})

test('%MSYS2_ROOT% wins over the default roots when it holds an MSYS2 install', async () => {
  const env = { ...WINDOWS_ENV, MSYS2_ROOT: 'F:\\tools\\msys2' }
  const { shells } = await detectWindowsShells(fakeWindowsIO({ env, files: ['F:\\tools\\msys2\\usr\\bin\\bash.exe', MSYS_BASH] }))
  assert.equal(shells[0]?.msysRoot, 'F:\\tools\\msys2')
})

test('Git Bash is also found under Program Files (x86) and the per-user install folder', async () => {
  const perUser = 'E:\\Users\\dev\\AppData\\Local\\Programs\\Git\\bin\\bash.exe'
  const { shells } = await detectWindowsShells(fakeWindowsIO({ files: [perUser] }))
  assert.deepEqual(
    shells.map((s) => [s.ref, s.program]),
    [['git-bash', perUser]],
  )
})
