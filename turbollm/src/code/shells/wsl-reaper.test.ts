import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { wslStdinPayload } from './launch-wsl'
import {
  _setWslRunner,
  KILL_TOKEN_RE,
  killWslGroup,
  newKillToken,
  registerWslGroup,
  releaseAllWslScopes,
  releaseWslScope,
  wslKillArgs,
  wslReleaseArgs,
} from './wsl-reaper'

// Unit tests of the Linux-side reaper. The scripts run for real only in the Linux-only test at the end (and in the
// Docker fixture); the Windows side, wsl.exe itself on a real distro, is checked by hand.

const T1 = '0123456789abcdef'
const T2 = 'fedcba9876543210'

let calls: string[][] = []

beforeEach(async () => {
  _setWslRunner(async () => {})
  await releaseAllWslScopes()
  calls = []
  _setWslRunner(async (args) => {
    calls.push(args)
  })
})

afterEach(() => {
  _setWslRunner(null)
})

test('a kill token is 16 lowercase hex digits and fresh each time', () => {
  const first = newKillToken()
  assert.match(first, KILL_TOKEN_RE)
  assert.notEqual(newKillToken(), first)
})

test('the kill token pattern refuses anything a shell could read as more than a word', () => {
  for (const bad of ['zz', '0123456789ABCDEF', '0123456789abcdef0', '0123456789abcde', '0123456789abcde;']) {
    assert.doesNotMatch(bad, KILL_TOKEN_RE)
  }
})

test('the kill argv kills the pidfile\'s group, then every process carrying the token, then removes the pidfile', () => {
  assert.deepEqual(wslKillArgs('Arch', T1), [
    '-d',
    'Arch',
    '--exec',
    'sh',
    '-c',
    `f=/tmp/.turbollm-cmd-${T1}; [ -s "$f" ] && kill -KILL -- -"$(cat "$f")" 2>/dev/null; ` +
      `for d in /proc/[0-9]*; do tr '\\0' '\\n' <"$d/environ" 2>/dev/null | grep -qx 'TURBOLLM_CMD_TOKEN=${T1}' ` +
      `&& kill -KILL "\${d#/proc/}" 2>/dev/null; done; rm -f "$f"`,
  ])
})

test('the release argv sweeps by any of the tokens, with no group kill, then removes each pidfile', () => {
  assert.deepEqual(wslReleaseArgs('Arch', [T1, T2]), [
    '-d',
    'Arch',
    '--exec',
    'sh',
    '-c',
    `for d in /proc/[0-9]*; do tr '\\0' '\\n' <"$d/environ" 2>/dev/null | grep -qxE 'TURBOLLM_CMD_TOKEN=(${T1}|${T2})' ` +
      `&& kill -KILL "\${d#/proc/}" 2>/dev/null; done; rm -f /tmp/.turbollm-cmd-${T1} /tmp/.turbollm-cmd-${T2}`,
  ])
})

test('the argv builders refuse a distro or token that is not a plain name', () => {
  assert.throws(() => wslKillArgs('bad name', T1))
  assert.throws(() => wslKillArgs('Arch', "x'; reboot; '"))
  assert.throws(() => wslReleaseArgs('bad name', [T1]))
})

test('the release argv drops an invalid token with a warning and keeps the valid ones', (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const args = wslReleaseArgs('Arch', [T1, 'zz;reboot'])
  assert.ok(!args.join(' ').includes('reboot'))
  assert.ok(args[5].includes(T1))
  assert.equal(warn.mock.callCount(), 1)
})

test('killing a group runs the kill argv once through wsl.exe', async () => {
  await killWslGroup('Arch', T1)
  assert.deepEqual(calls, [wslKillArgs('Arch', T1)])
})

test('killing with an invalid token warns and runs nothing', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  await killWslGroup('Arch', 'zz')
  await killWslGroup('bad name', T1)
  assert.deepEqual(calls, [])
  assert.equal(warn.mock.callCount(), 2)
})

test('a kill whose wsl.exe call fails only warns', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  _setWslRunner(async () => {
    throw new Error('wsl.exe is gone')
  })
  await killWslGroup('Arch', T1)
  assert.equal(warn.mock.callCount(), 1)
})

test('releasing a scope with tokens on two distros makes one call per distro, then forgets the scope', async () => {
  registerWslGroup('code-session:a', 'Arch', T1)
  registerWslGroup('code-session:a', 'Ubuntu', T2)
  await releaseWslScope('code-session:a')
  assert.deepEqual(
    calls.sort((x, y) => x[1].localeCompare(y[1])),
    [wslReleaseArgs('Arch', [T1]), wslReleaseArgs('Ubuntu', [T2])],
  )
  calls = []
  await releaseWslScope('code-session:a')
  assert.deepEqual(calls, [])
})

test('tokens of one scope on one distro are swept in a single call', async () => {
  registerWslGroup('code-session:a', 'Arch', T1)
  registerWslGroup('code-session:a', 'Arch', T2)
  await releaseWslScope('code-session:a')
  assert.deepEqual(calls, [wslReleaseArgs('Arch', [T1, T2])])
})

test('releasing a scope that registered nothing runs nothing', async () => {
  await releaseWslScope('code-session:none')
  assert.deepEqual(calls, [])
})

test('a scope keeps at most 64 groups, forgetting the oldest with one warning that names the scope', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const tokens = Array.from({ length: 65 }, (_, i) => i.toString(16).padStart(16, '0'))
  for (const token of tokens) registerWslGroup('code-session:many', 'Arch', token)
  assert.equal(warn.mock.callCount(), 1)
  assert.match(String(warn.mock.calls[0].arguments[0]), /code-session:many/)
  await releaseWslScope('code-session:many')
  assert.deepEqual(calls, [wslReleaseArgs('Arch', tokens.slice(1))])
})

test('registering an invalid token or distro warns and is never placed in any script', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  registerWslGroup('code-session:bad', 'Arch', "zz'; reboot; '")
  registerWslGroup('code-session:bad', 'bad name', T1)
  await releaseWslScope('code-session:bad')
  assert.deepEqual(calls, [])
  assert.equal(warn.mock.callCount(), 2)
})

test('a release whose wsl.exe call rejects does not reject, and the scope is still forgotten', async (t) => {
  t.mock.method(console, 'warn', () => {})
  _setWslRunner(async () => {
    throw new Error('timed out')
  })
  registerWslGroup('code-session:a', 'Arch', T1)
  await releaseWslScope('code-session:a')
  _setWslRunner(async (args) => {
    calls.push(args)
  })
  await releaseWslScope('code-session:a')
  assert.deepEqual(calls, [])
})

test('releasing all scopes covers every scope and leaves none behind', async () => {
  registerWslGroup('code-session:a', 'Arch', T1)
  registerWslGroup('code-session:b', 'Arch', T2)
  await releaseAllWslScopes()
  assert.equal(calls.length, 2)
  calls = []
  await releaseAllWslScopes()
  assert.deepEqual(calls, [])
})

const linuxOnly = process.platform !== 'linux' && 'needs Linux: setsid and /proc'

test('on Linux, the kill script ends a real setsid bash tree, including a child that left the group', { skip: linuxOnly }, async () => {
  _setWslRunner(runLocallyInsteadOfWsl)
  const token = newKillToken()
  const child = spawn('setsid', ['bash', '-s'], { stdio: ['pipe', 'ignore', 'ignore'] })
  child.stdin.end(wslStdinPayload('sleep 601 & nohup sleep 602 >/dev/null 2>&1 & setsid sleep 603 & sleep 604', token))
  try {
    await waitFor(() => existsSync(`/tmp/.turbollm-cmd-${token}`) && pidsCarrying(token).length >= 4)
    await killWslGroup('local', token)
    await waitFor(() => pidsCarrying(token).length === 0)
    assert.deepEqual(pidsCarrying(token), [])
    assert.equal(existsSync(`/tmp/.turbollm-cmd-${token}`), false)
  } finally {
    for (const pid of pidsCarrying(token)) process.kill(pid, 'SIGKILL')
  }
})

function runLocallyInsteadOfWsl(wslArgs: string[]): Promise<void> {
  const [program, ...args] = wslArgs.slice(wslArgs.indexOf('--exec') + 1)
  return new Promise((resolve) => spawn(program, args, { stdio: 'ignore' }).on('close', () => resolve()))
}

function pidsCarrying(token: string): number[] {
  return readdirSync('/proc')
    .filter((name) => /^[0-9]+$/.test(name))
    .filter((pid) => environOf(pid).includes(`TURBOLLM_CMD_TOKEN=${token}`))
    .map(Number)
}

function environOf(pid: string): string[] {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
  } catch {
    return []
  }
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition() && Date.now() < deadline) await delay(25)
}
