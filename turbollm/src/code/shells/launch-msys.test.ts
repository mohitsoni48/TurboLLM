import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TIE_GATE } from './gates'
import { createMsysLaunchSpec } from './launch-msys'
import type { Msys2Env, ResolvedShell } from './types'

function msys2(env: Msys2Env): ResolvedShell {
  return {
    ref: `msys2:${env}`,
    label: `MSYS2 ${env.toUpperCase()}`,
    family: 'msys',
    os: 'Windows',
    program: 'D:\\msys64\\usr\\bin\\bash.exe',
    msysRoot: 'D:\\msys64',
    msysEnv: env,
  }
}

test('the spec carries the shell ref and the msys family, with no kill hooks', () => {
  const spec = createMsysLaunchSpec(msys2('clang64'))
  assert.equal(spec.ref, 'msys2:clang64')
  assert.equal(spec.family, 'msys')
  assert.equal(spec.onKill, undefined)
  assert.equal(spec.afterExit, undefined)
})

test('ungated, a login shell runs the command with MSYSTEM set and the cwd kept', () => {
  assert.deepEqual(createMsysLaunchSpec(msys2('clang64')).build('cmake --build .', 'D:\\repo', false, 'code-session:test'), {
    program: 'D:\\msys64\\usr\\bin\\bash.exe',
    args: ['-lc', 'cmake --build .'],
    env: { MSYSTEM: 'CLANG64', CHERE_INVOKING: '1' },
    stdinPayload: undefined,
    spawnCwd: 'D:\\repo',
  })
})

test('gated, the tie gate comes before the command and one newline is written once tied', () => {
  assert.deepEqual(createMsysLaunchSpec(msys2('ucrt64')).build('make', 'D:\\repo', true, 'code-session:test'), {
    program: 'D:\\msys64\\usr\\bin\\bash.exe',
    args: ['-lc', `${TIE_GATE}make`],
    env: { MSYSTEM: 'UCRT64', CHERE_INVOKING: '1' },
    stdinPayload: '\n',
    spawnCwd: 'D:\\repo',
  })
})

test('the environment never sets MSYS2_PATH_TYPE, HOME or PATH', () => {
  const env = createMsysLaunchSpec(msys2('mingw64')).build('make', 'D:\\repo', true, 'code-session:test').env ?? {}
  assert.deepEqual(Object.keys(env).sort(), ['CHERE_INVOKING', 'MSYSTEM'])
})

test('the description names the toolchain on PATH', () => {
  assert.deepEqual(createMsysLaunchSpec(msys2('clang64')).describe, {
    label: 'MSYS2 CLANG64',
    os: 'Windows',
    pathStyle: 'posix-msys',
    note: 'The CLANG64 toolchain is on PATH.',
  })
})

test('the plain MSYS environment has no toolchain note', () => {
  assert.deepEqual(createMsysLaunchSpec(msys2('msys')).describe, { label: 'MSYS2 MSYS', os: 'Windows', pathStyle: 'posix-msys' })
})
