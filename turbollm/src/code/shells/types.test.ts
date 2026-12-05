// The shell seams are types; tsc checks that the fakes below fit them. Each lane builds against these shapes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BuiltCommand, Msys2Env, ParsedShellRef, ResolvedShell, ShellCatalogPort, ShellLaunchSpec } from './types'

const MSYS2_ENV_KEYS = {
  msys: 1, ucrt64: 1, clang64: 1, clangarm64: 1, mingw64: 1, mingw32: 1, clang32: 1,
} satisfies Record<Msys2Env, 1>

const PARSED_KINDS = {
  auto: 1, 'git-bash': 1, msys2: 1, wsl: 1, pwsh: 1, 'windows-powershell': 1, posix: 1, custom: 1,
} satisfies Record<ParsedShellRef['kind'], 1>

const ARCH: ResolvedShell = {
  ref: 'wsl:Arch', label: 'WSL: Arch', family: 'wsl', os: 'Windows', program: 'C:\\Windows\\System32\\wsl.exe', distro: 'Arch',
}

const ECHO_SPEC: ShellLaunchSpec = {
  ref: 'posix:/bin/sh',
  family: 'posix',
  build: (command, cwd): BuiltCommand => ({ program: '/bin/sh', args: ['-c', command], spawnCwd: cwd }),
  describe: { label: 'sh (/bin/sh)', os: 'Linux', pathStyle: 'linux' },
}

const ONE_SHELL_CATALOG: ShellCatalogPort = {
  list: async () => ({ shells: [ARCH] }),
  resolve: async (ref) =>
    ref === ARCH.ref ? { ok: true, shell: ARCH } : { ok: false, code: 'shell_unavailable', message: `${ref} is gone.` },
  validateCustom: async () => ({ ok: false, code: 'not_found', message: 'No file there.' }),
  cachedLabel: (ref) => (ref === ARCH.ref ? ARCH.label : undefined),
}

test('the seams name every MSYS2 environment and every ShellRef kind', () => {
  assert.equal(Object.keys(MSYS2_ENV_KEYS).length, 7)
  assert.equal(Object.keys(PARSED_KINDS).length, 8)
})

test('a launch spec builds the program, argv and spawn folder for a command', () => {
  assert.deepEqual(ECHO_SPEC.build('echo hi', '/repo', false, 'code-session:test'), { program: '/bin/sh', args: ['-c', 'echo hi'], spawnCwd: '/repo' })
})

test('a catalog port resolves a known ref and refuses an unknown one', async () => {
  assert.deepEqual(await ONE_SHELL_CATALOG.resolve('wsl:Arch'), { ok: true, shell: ARCH })
  assert.equal((await ONE_SHELL_CATALOG.resolve('wsl:Gone')).ok, false)
  assert.equal(ONE_SHELL_CATALOG.cachedLabel('git-bash'), undefined)
})
