import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { TIE_GATE } from './gates'
import { createPosixLaunchSpec } from './launch-posix'
import type { ResolvedShell } from './types'

const GIT_BASH: ResolvedShell = {
  ref: 'git-bash',
  label: 'Git Bash',
  family: 'posix',
  os: 'Windows',
  program: 'C:\\Program Files\\Git\\bin\\bash.exe',
}
const LINUX_FISH: ResolvedShell = {
  ref: 'posix:/usr/bin/fish',
  label: 'fish (/usr/bin/fish)',
  family: 'posix',
  os: 'Linux',
  program: '/usr/bin/fish',
  nonPosix: true,
}
const MAC_ZSH: ResolvedShell = { ref: 'posix:/bin/zsh', label: 'zsh (/bin/zsh)', family: 'posix', os: 'macOS', program: '/bin/zsh' }

test('the spec carries the shell ref and the posix family, with no kill hooks', () => {
  const spec = createPosixLaunchSpec(GIT_BASH)
  assert.equal(spec.ref, 'git-bash')
  assert.equal(spec.family, 'posix')
  assert.equal(spec.onKill, undefined)
  assert.equal(spec.afterExit, undefined)
})

test('ungated, the command is the -c argument and nothing goes to stdin', () => {
  assert.deepEqual(createPosixLaunchSpec(GIT_BASH).build('make -j8', 'D:\\repo', false, 'code-session:test'), {
    program: GIT_BASH.program,
    args: ['-c', 'make -j8'],
    stdinPayload: undefined,
    spawnCwd: 'D:\\repo',
  })
})

test('gated, the tie gate comes before the command and one newline is written once tied', () => {
  assert.deepEqual(createPosixLaunchSpec(GIT_BASH).build('make -j8', 'D:\\repo', true, 'code-session:test'), {
    program: GIT_BASH.program,
    args: ['-c', `${TIE_GATE}make -j8`],
    stdinPayload: '\n',
    spawnCwd: 'D:\\repo',
  })
})

test('the spec never sets an environment or a kill token', () => {
  const built = createPosixLaunchSpec(GIT_BASH).build('ls', 'D:\\repo', true, 'code-session:test')
  assert.equal(built.env, undefined)
  assert.equal(built.killToken, undefined)
})

test('on Windows the description uses MSYS-style paths', () => {
  assert.deepEqual(createPosixLaunchSpec(GIT_BASH).describe, { label: 'Git Bash', os: 'Windows', pathStyle: 'posix-msys' })
})

test('on Linux the description uses Linux paths, and fish is noted as not POSIX', () => {
  assert.deepEqual(createPosixLaunchSpec(LINUX_FISH).describe, {
    label: 'fish (/usr/bin/fish)',
    os: 'Linux',
    pathStyle: 'linux',
    note: 'not POSIX: fish syntax',
  })
})

test('on macOS the description also uses POSIX (linux-style) paths', () => {
  assert.deepEqual(createPosixLaunchSpec(MAC_ZSH).describe, { label: 'zsh (/bin/zsh)', os: 'macOS', pathStyle: 'linux' })
})

test('the built command really runs under /bin/sh', { skip: process.platform === 'win32' }, () => {
  const sh: ResolvedShell = { ref: 'posix:/bin/sh', label: 'sh (/bin/sh)', family: 'posix', os: 'Linux', program: '/bin/sh' }
  const built = createPosixLaunchSpec(sh).build('echo hi', process.cwd(), false, 'code-session:test')
  const run = spawnSync(built.program, built.args, { cwd: built.spawnCwd, encoding: 'utf8' })
  assert.equal(run.stdout, 'hi\n')
})
