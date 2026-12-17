import assert from 'node:assert/strict'
import os from 'node:os'
import { test } from 'node:test'
import { createWslLaunchSpec, wslGitConfigWslenv, wslLaunchArgs, wslStdinPayload } from './launch-wsl'
import type { ResolvedShell } from './types'
import { _setWslRunner, releaseWslScope, scopePrefix, WSL_TOKEN_VAR, wslKillArgs, wslPidfile, wslReleaseArgs } from './wsl-reaper'

// These tests pin what the daemon hands to wsl.exe. They do not run wsl.exe: the launch on a real distro (-d, --cd,
// UNC repos) and the Windows-side kill of wsl.exe are checked by hand on a machine with a WSL distro.

const TOKEN = '0123456789abcdef'
const WSL_EXE = 'C:\\Windows\\System32\\wsl.exe'

function wslShell(distro: string): ResolvedShell {
  return { ref: `wsl:${distro}`, label: `WSL: ${distro}`, family: 'wsl', os: 'Windows', program: WSL_EXE, distro }
}

const SCOPE = 'code-session:s1'
const fixedToken = () => TOKEN

test('the spec names the WSL family and describes the distro as Linux with Linux paths', () => {
  const spec = createWslLaunchSpec(wslShell('Arch'), fixedToken)
  assert.equal(spec.ref, 'wsl:Arch')
  assert.equal(spec.family, 'wsl')
  assert.deepEqual(spec.describe, { label: 'WSL: Arch', os: 'Linux', pathStyle: 'linux' })
})

test('build hands wsl.exe a fixed argv that starts bash in its own process group, waiting for its exit code, reading the script from stdin', () => {
  const built = createWslLaunchSpec(wslShell('Arch'), fixedToken).build('make -j8', 'D:\\repo', true, 'code-session:test')
  assert.deepEqual(built.args, ['-d', 'Arch', '--cd', 'D:\\repo', '--exec', 'setsid', '-w', 'bash', '-s'])
  assert.ok(built.program.endsWith('\\System32\\wsl.exe'))
  assert.equal(built.killToken, TOKEN)
})

test('build puts the command inside a brace group on stdin, after the token export and the pidfile write', () => {
  const built = createWslLaunchSpec(wslShell('Arch'), fixedToken).build('make -j8', 'D:\\repo', false, 'code-session:test')
  assert.equal(
    built.stdinPayload,
    `export TURBOLLM_CMD_TOKEN=${TOKEN}\n` +
      `printf %s "$$" >/tmp/.turbollm-cmd-${TOKEN}\n` +
      '{\nmake -j8\n} </dev/null\n',
  )
})

test('build spawns wsl.exe from the temp folder, since --cd sets the Linux cwd and Node cannot spawn in a UNC folder', () => {
  const built = createWslLaunchSpec(wslShell('Arch'), fixedToken).build('ls', '\\\\wsl.localhost\\Arch\\home\\u\\repo', true, 'code-session:test')
  assert.equal(built.spawnCwd, os.tmpdir())
  assert.equal(built.args[3], '\\\\wsl.localhost\\Arch\\home\\u\\repo')
})

test('build forwards git\'s foreground-gc config into WSL through WSLENV', () => {
  const built = createWslLaunchSpec(wslShell('Arch'), fixedToken).build('git commit', 'D:\\repo', true, 'code-session:test')
  assert.ok(built.env?.WSLENV?.split(':').includes('GIT_CONFIG_COUNT/u'))
})

test('a command with quotes, a subshell and a closing brace is passed through verbatim on stdin, never on the argv', () => {
  const command = `echo 'a' "b" $(date) }`
  const built = createWslLaunchSpec(wslShell('Arch'), fixedToken).build(command, 'D:\\repo', true, 'code-session:test')
  assert.ok(built.stdinPayload?.includes(`{\n${command}\n} </dev/null\n`))
  assert.ok(built.args.every((arg) => !arg.includes(command)))
})

test('each build mints its own kill token', () => {
  let n = 0
  const spec = createWslLaunchSpec(wslShell('Arch'), () => `${'0'.repeat(15)}${n++}`)
  assert.notEqual(spec.build('ls', 'D:\\repo', true, 'code-session:test').killToken, spec.build('ls', 'D:\\repo', true, 'code-session:test').killToken)
})

test('the default token is a fresh 16-hex-digit value that starts with the session scope\'s prefix', () => {
  const built = createWslLaunchSpec(wslShell('Arch')).build('ls', 'D:\\repo', true, SCOPE)
  assert.match(built.killToken ?? '', /^[0-9a-f]{16}$/)
  assert.ok(built.killToken?.startsWith(scopePrefix(SCOPE)))
})

test('each token is minted for the scope the command runs in', () => {
  const scopes: string[] = []
  const spec = createWslLaunchSpec(wslShell('Arch'), (scope) => {
    scopes.push(scope)
    return TOKEN
  })
  spec.build('ls', 'D:\\repo', true, SCOPE)
  assert.deepEqual(scopes, [SCOPE])
})

test('the stdin payload exports the token variable and writes the pidfile the reaper reads', () => {
  const payload = wslStdinPayload('ls', TOKEN)
  assert.ok(payload.startsWith(`export ${WSL_TOKEN_VAR}=${TOKEN}\n`))
  assert.ok(payload.includes(`>${wslPidfile(TOKEN)}\n`))
})

test('a distro name that is not a plain WSL name is refused rather than placed on the argv', () => {
  assert.throws(() => wslLaunchArgs('bad name', 'D:\\repo'))
  assert.throws(() => createWslLaunchSpec(wslShell('bad name'), fixedToken))
})

test('a shell without a distro is refused', () => {
  const { distro: _distro, ...noDistro } = wslShell('Arch')
  assert.throws(() => createWslLaunchSpec(noDistro, fixedToken))
})

test('a kill token that is not 16 hex digits is refused rather than placed in the script', () => {
  assert.throws(() => wslStdinPayload('ls', 'zz'))
  assert.throws(() => createWslLaunchSpec(wslShell('Arch'), () => 'zz').build('ls', 'D:\\repo', true, 'code-session:test'))
})

test('on Stop or timeout, the spec kills the command\'s Linux group in its distro', async () => {
  const calls: string[][] = []
  _setWslRunner(async (args) => {
    calls.push(args)
  })
  try {
    await createWslLaunchSpec(wslShell('Arch'), fixedToken).onKill?.(TOKEN, 'code-session:s1')
    assert.deepEqual(calls, [wslKillArgs('Arch', TOKEN)])
  } finally {
    _setWslRunner(null)
  }
})

test('a kill without a token runs nothing', async () => {
  const calls: string[][] = []
  _setWslRunner(async (args) => {
    calls.push(args)
  })
  try {
    await createWslLaunchSpec(wslShell('Arch'), fixedToken).onKill?.(undefined, 'code-session:s1')
    assert.deepEqual(calls, [])
  } finally {
    _setWslRunner(null)
  }
})

test('after a command exits, its distro is held under the session scope until the scope is released', async () => {
  const calls: string[][] = []
  _setWslRunner(async (args) => {
    calls.push(args)
  })
  try {
    const spec = createWslLaunchSpec(wslShell('Arch'), fixedToken)
    spec.afterExit?.(TOKEN, 'code-session:s2')
    spec.afterExit?.(undefined, 'code-session:s2')
    await releaseWslScope('code-session:s2')
    assert.deepEqual(calls, [wslReleaseArgs('Arch', scopePrefix('code-session:s2'))])
  } finally {
    _setWslRunner(null)
  }
})

test('WSLENV forwarding keeps the existing WSLENV and names the two gc entries after none already set', () => {
  assert.equal(
    wslGitConfigWslenv({ WSLENV: 'FOO/p' }),
    'FOO/p:GIT_CONFIG_COUNT/u:GIT_CONFIG_KEY_0/u:GIT_CONFIG_VALUE_0/u:GIT_CONFIG_KEY_1/u:GIT_CONFIG_VALUE_1/u',
  )
})

test('WSLENV forwarding with no existing WSLENV starts with the count', () => {
  assert.equal(
    wslGitConfigWslenv({}),
    'GIT_CONFIG_COUNT/u:GIT_CONFIG_KEY_0/u:GIT_CONFIG_VALUE_0/u:GIT_CONFIG_KEY_1/u:GIT_CONFIG_VALUE_1/u',
  )
})

test('WSLENV forwarding counts from an existing GIT_CONFIG_COUNT the way withForegroundGitGc does, forwarding every entry', () => {
  assert.equal(
    wslGitConfigWslenv({ GIT_CONFIG_COUNT: '1' }),
    'GIT_CONFIG_COUNT/u:GIT_CONFIG_KEY_0/u:GIT_CONFIG_VALUE_0/u:GIT_CONFIG_KEY_1/u:GIT_CONFIG_VALUE_1/u:' +
      'GIT_CONFIG_KEY_2/u:GIT_CONFIG_VALUE_2/u',
  )
})

test('WSLENV forwarding ignores a GIT_CONFIG_COUNT that is not a positive whole number', () => {
  assert.equal(wslGitConfigWslenv({ GIT_CONFIG_COUNT: 'x' }), wslGitConfigWslenv({}))
})
