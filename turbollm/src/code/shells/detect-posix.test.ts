import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectPosixShells } from './detect-posix'
import type { DetectIO } from './types'

const ETC_SHELLS = [
  '# /etc/shells: valid login shells',
  '/bin/sh',
  '/usr/bin/sh',
  '',
  '/bin/bash',
  '/bin/zsh',
  '/usr/bin/fish',
  '/usr/bin/pwsh',
  '/usr/sbin/nologin',
  '/bin/false',
  '/usr/bin/tmux',
  'relative/bash',
  '/opt/locked/ksh',
].join('\n')

interface FakePosix {
  etcShells?: string | null
  shell?: string
  platform?: NodeJS.Platform
  notExecutable?: string[]
  realpaths?: Record<string, string>
}

function fakePosixIO(machine: FakePosix): DetectIO {
  const notExecutable = new Set(machine.notExecutable ?? [])
  return {
    platform: machine.platform ?? 'linux',
    env: machine.shell ? { SHELL: machine.shell } : {},
    exists: async () => true,
    stat: async () => ({ isFile: () => true, isDirectory: () => false }),
    readFile: async (p) => (p === '/etc/shells' ? (machine.etcShells ?? null) : null),
    access: async (p) => !notExecutable.has(p),
    realpath: async (p) => machine.realpaths?.[p] ?? p,
    regQuery: async () => ({ stdout: null, timedOut: false }),
    resolveExecutable: () => null,
    now: () => 0,
  }
}

const DEFAULT_MACHINE: FakePosix = {
  etcShells: ETC_SHELLS,
  shell: '/bin/zsh',
  notExecutable: ['/opt/locked/ksh'],
  realpaths: { '/usr/bin/sh': '/bin/sh' },
}

async function shellsOn(io: DetectIO) {
  return (await detectPosixShells(io)).shells
}

test('a POSIX detection is always complete: it has no time budget', async () => {
  assert.equal((await detectPosixShells(fakePosixIO(DEFAULT_MACHINE))).complete, true)
})

test('lists the executable POSIX and PowerShell shells from /etc/shells, once per real file', async () => {
  const shells = await shellsOn(fakePosixIO(DEFAULT_MACHINE))
  assert.deepEqual(
    shells.map((s) => [s.ref, s.label, s.family, s.program]),
    [
      ['posix:/bin/sh', 'sh (/bin/sh)', 'posix', '/bin/sh'],
      ['posix:/bin/bash', 'bash (/bin/bash)', 'posix', '/bin/bash'],
      ['posix:/bin/zsh', 'zsh (/bin/zsh)', 'posix', '/bin/zsh'],
      ['posix:/usr/bin/fish', 'fish (/usr/bin/fish)', 'posix', '/usr/bin/fish'],
      ['posix:/usr/bin/pwsh', 'pwsh (/usr/bin/pwsh)', 'powershell', '/usr/bin/pwsh'],
    ],
  )
})

test('fish is marked as not POSIX, the others are not', async () => {
  const shells = await shellsOn(fakePosixIO(DEFAULT_MACHINE))
  assert.deepEqual(
    shells.filter((s) => s.nonPosix).map((s) => s.ref),
    ['posix:/usr/bin/fish'],
  )
})

test('$SHELL is marked as the login shell', async () => {
  const shells = await shellsOn(fakePosixIO(DEFAULT_MACHINE))
  assert.deepEqual(
    shells.filter((s) => s.isLoginShell).map((s) => s.ref),
    ['posix:/bin/zsh'],
  )
})

test('$SHELL matches through symlinks', async () => {
  const machine = { ...DEFAULT_MACHINE, shell: '/usr/local/bin/zsh', realpaths: { '/usr/local/bin/zsh': '/bin/zsh' } }
  const shells = await shellsOn(fakePosixIO(machine))
  assert.deepEqual(
    shells.filter((s) => s.isLoginShell).map((s) => s.ref),
    ['posix:/bin/zsh'],
  )
})

test('a $SHELL that is not in /etc/shells is not added', async () => {
  const shells = await shellsOn(fakePosixIO({ ...DEFAULT_MACHINE, shell: '/home/me/bin/bash' }))
  assert.ok(!shells.some((s) => s.ref === 'posix:/home/me/bin/bash'))
  assert.ok(!shells.some((s) => s.isLoginShell))
})

test('the OS is macOS on darwin and Linux elsewhere, and the program path is the detail', async () => {
  const mac = await shellsOn(fakePosixIO({ ...DEFAULT_MACHINE, platform: 'darwin' }))
  const linux = await shellsOn(fakePosixIO(DEFAULT_MACHINE))
  assert.ok(mac.every((s) => s.os === 'macOS'))
  assert.ok(linux.every((s) => s.os === 'Linux' && s.detail === s.program))
})

test('a missing /etc/shells gives an empty list', async () => {
  assert.deepEqual(await shellsOn(fakePosixIO({ etcShells: null })), [])
})
