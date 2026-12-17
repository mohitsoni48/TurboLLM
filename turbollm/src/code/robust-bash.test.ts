// Unit tests for robust-bash.ts's Stop-button reliability fix (founder-reported gap,
// 2026-07-17). Exercises real spawned processes and real abort signals — not mocks — matching
// this codebase's own testing discipline for exactly this class of timing/process-lifecycle bug
// (see the module's own header for the live, timed testing that found the original bug).
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { realpathSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { _probeDescendantsViaWmiForTest, _setWmiProbe, createRobustBashOperations, TIE_GATE } from './robust-bash'
import type { BuiltCommand, ShellLaunchSpec } from './shells/types'
import { tetherPlatform } from '../util/tether'
import { tmpDir } from '../test-support/tmp'

function tmp(): string {
  return tmpDir('tllm-robust-bash-')
}

test('exec: runs a real command and returns its output + exit code', async () => {
  const ops = createRobustBashOperations({ sessionLabel: 'test-basic' })
  const chunks: string[] = []
  const result = await ops.exec('echo hello-robust-bash', tmp(), {
    onData: (d) => chunks.push(d.toString()),
  })
  assert.equal(result.exitCode, 0)
  assert.match(chunks.join(''), /hello-robust-bash/)
})

test('exec: a nonzero exit code is reported, not thrown', async () => {
  const ops = createRobustBashOperations({ sessionLabel: 'test-exit-code' })
  const result = await ops.exec('exit 7', tmp(), { onData: () => {} })
  assert.equal(result.exitCode, 7)
})

test('exec: throws "Working directory does not exist" for a missing cwd, without spawning', async () => {
  const ops = createRobustBashOperations({ sessionLabel: 'test-missing-cwd' })
  await assert.rejects(
    () => ops.exec('echo unreachable', join(tmp(), 'does-not-exist'), { onData: () => {} }),
    /Working directory does not exist/,
  )
})

test('exec: an already-aborted signal rejects immediately without spawning', async () => {
  const ops = createRobustBashOperations({ sessionLabel: 'test-preaborted' })
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(
    () => ops.exec('echo unreachable', tmp(), { onData: () => {}, signal: ac.signal }),
    /aborted/,
  )
})

test('exec: aborting mid-command kills the real process within a bounded time (the actual bug this fixes)', async () => {
  const ops = createRobustBashOperations({ sessionLabel: 'test-live-abort' })
  const ac = new AbortController()
  const chunks: string[] = []
  const start = Date.now()
  const execPromise = ops.exec('sleep 30', tmp(), { onData: (d) => chunks.push(d.toString()), signal: ac.signal })
  // Give the shell a moment to actually spawn and start `sleep` before aborting — aborting
  // instantly would only prove the pre-spawn fast path (already covered above).
  await new Promise((r) => setTimeout(r, 300))
  ac.abort()
  await assert.rejects(() => execPromise, /aborted/)
  const elapsedMs = Date.now() - start
  // Must resolve well before `sleep 30` would naturally finish — this is the actual regression
  // test for "most of the time it doesn't work and waits for completion." Generous bound (the
  // module's own VERIFY_GRACE_MS + FINAL_VERIFY_MS ceiling plus scheduling slack), still an order
  // of magnitude under the 30s the unfixed bug could leave a process running for.
  assert.ok(elapsedMs < 10_000, `expected abort to resolve in well under 10s, took ${elapsedMs}ms`)
})

test('exec: a timeout kills the real process the same way an abort does', async () => {
  const ops = createRobustBashOperations({ sessionLabel: 'test-timeout' })
  const start = Date.now()
  await assert.rejects(
    () => ops.exec('sleep 30', tmp(), { onData: () => {}, timeout: 1 }),
    /timeout:1/,
  )
  const elapsedMs = Date.now() - start
  assert.ok(elapsedMs < 10_000, `expected timeout-triggered kill to resolve in well under 10s, took ${elapsedMs}ms`)
})

/** Runs TIE_GATE and a command after it under `shell`, with TMOUT=1 exported, and writes the gate's line 1.5 s in. */
async function runGate(shell: string, extra: NodeJS.ProcessEnv, command: string) {
  const child = spawn(shell, ['-c', `${TIE_GATE}${command}`], { env: { ...process.env, ...extra, TMOUT: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })
  const t0 = Date.now()
  let startedAt = 0
  let out = ''
  let err = ''
  child.stdout.on('data', (d: Buffer) => { if (!startedAt) startedAt = Date.now(); out += d.toString() })
  child.stderr.on('data', (d: Buffer) => { err += d.toString() })
  const line = setTimeout(() => child.stdin.end('\n'), 1500)
  const [code] = await new Promise<[number | null]>((resolve) => child.once('close', (c) => resolve([c])))
  clearTimeout(line)
  return { code, waited: startedAt - t0, out, err }
}

// On Windows a Code bash command waits behind TIE_GATE until its job exists (exec above). bash's read takes an exported
// TMOUT for a timeout, so the plain `read` let the command start TMOUT seconds in, before its line, untied. A
// `TMOUT= read` would not do where TMOUT is readonly (here through BASH_ENV, which a `bash -c` reads): the
// assignment fails and the read still times out. Git Bash is bash, so it runs here under the first bash on PATH: on a
// Mac that can be /bin/bash, 3.2, whose timed-out read returns 1, as at EOF.
const gateSkip = process.platform === 'win32' ? 'the host bash; on Windows win-job-sentinel.test.ts runs the gate in Git Bash'
  : spawnSync('sh', ['-c', 'command -v bash']).status === 0 ? false : 'needs bash'
test('TIE_GATE: bash runs the command only once its line comes, past an exported TMOUT and a readonly one; the command keeps TMOUT, and /dev/null as its stdin', { skip: gateSkip }, async () => {
  const dir = tmp()
  const bashEnv = join(dir, 'bash-env')
  writeFileSync(bashEnv, 'readonly TMOUT\n')
  for (const [what, extra] of [['exported', {}], ['readonly too', { BASH_ENV: bashEnv }]] as const) {
    const { code, waited, out, err } = await runGate('bash', extra, `echo started; printf '%s\\n' "$TMOUT"; read -r x && echo "stdin: $x" || echo stdin-empty`)
    assert.equal(code, 0, `${what}: ${err}`)
    assert.ok(waited >= 1400, `${what}: the command waited for its line past TMOUT=1 (it started after ${waited} ms)`)
    assert.deepEqual(out.trim().split('\n'), ['started', '1', 'stdin-empty'], `${what}: it keeps TMOUT, and /dev/null as its stdin`)
    assert.equal(err, '', `${what}: nothing on stderr`)
  }
})

// A Code shellPath can name a shell whose read has no -t (dash; Debian's and Ubuntu's /bin/sh, macOS's /bin/dash):
// with the gate's `read -t` alone, its "Illegal option -t" went into the command's output and the command started at
// once, untied. The plain read after it waits for the line.
const dashSkip = process.platform === 'win32' ? 'a POSIX dash' : spawnSync('sh', ['-c', 'command -v dash']).status === 0 ? false : 'needs dash'
test('TIE_GATE: a shell whose read has no -t (dash) runs the command only once its line comes, and puts nothing on stderr', { skip: dashSkip }, async () => {
  const { code, waited, out, err } = await runGate('dash', {}, 'echo started; read -r x && echo "stdin: $x" || echo stdin-empty')
  assert.equal(code, 0, err)
  assert.ok(waited >= 1400, `the command waited for its line (it started after ${waited} ms)`)
  assert.deepEqual(out.trim().split('\n'), ['started', 'stdin-empty'], 'it keeps /dev/null as its stdin')
  assert.equal(err, '', 'nothing on stderr')
})

/** A launch spec that runs `script` under this very Node, recording what robust-bash asked of it. */
function nodeScriptSpec(script: string, extra: Partial<BuiltCommand> = {}, hooks: Partial<Pick<ShellLaunchSpec, 'onKill' | 'afterExit'>> = {}) {
  const builds: Array<{ command: string; cwd: string; gate: boolean }> = []
  const spec: ShellLaunchSpec = {
    ref: 'custom:test-node',
    family: 'posix',
    build: (command, cwd, gate) => {
      builds.push({ command, cwd, gate })
      return { program: process.execPath, args: ['-e', script], spawnCwd: cwd, ...extra }
    },
    describe: null,
    ...hooks,
  }
  return { spec, builds }
}

async function execCollecting(ops: ReturnType<typeof createRobustBashOperations>, cwd: string, opts: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}) {
  let out = ''
  const { exitCode } = await ops.exec('the-command', cwd, { onData: (d) => { out += d.toString() }, ...opts })
  return { exitCode, out }
}

function isAlivePid(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

test('launch spec: the spec\'s env reaches the child, merged over the base env', async () => {
  const { spec } = nodeScriptSpec(
    'process.stdout.write([process.env.TLLM_BASE, process.env.TLLM_SPEC, process.env.TLLM_BOTH].join(","))',
    { env: { TLLM_SPEC: 'from-spec', TLLM_BOTH: 'spec-wins' } },
  )
  const ops = createRobustBashOperations({ launch: spec, sessionLabel: 'test-spec-env' })
  const { exitCode, out } = await execCollecting(ops, tmp(), { env: { ...process.env, TLLM_BASE: 'from-base', TLLM_BOTH: 'base-loses' } })
  assert.equal(exitCode, 0)
  assert.equal(out, 'from-base,from-spec,spec-wins')
})

test('launch spec: the child runs in spawnCwd while the checked folder is still the cwd handed to exec', async () => {
  const checked = tmp()
  const spawnDir = tmp()
  const { spec, builds } = nodeScriptSpec('process.stdout.write(process.cwd())', { spawnCwd: spawnDir })
  const ops = createRobustBashOperations({ launch: spec, sessionLabel: 'test-spawn-cwd' })
  const { out } = await execCollecting(ops, checked)
  assert.equal(builds[0].cwd, checked)
  assert.equal(realpathSync(out), realpathSync(spawnDir))
  await assert.rejects(() => execCollecting(ops, join(checked, 'gone')), /Working directory does not exist/)
})

test('launch spec: the build is asked with the command and the platform\'s tie gate, and its stdinPayload reaches the child', async () => {
  const { spec, builds } = nodeScriptSpec(
    'let s="";process.stdin.on("data",(d)=>{s+=d});process.stdin.on("end",()=>process.stdout.write("got:"+s))',
    { stdinPayload: 'payload-from-spec' },
  )
  const ops = createRobustBashOperations({ launch: spec, sessionLabel: 'test-spec-stdin' })
  const { out } = await execCollecting(ops, tmp())
  assert.deepEqual({ command: builds[0].command, gate: builds[0].gate }, { command: 'the-command', gate: tetherPlatform() === 'win32' })
  assert.equal(out, 'got:payload-from-spec')
})

test('launch spec: without a stdinPayload the child\'s stdin is closed, not a pipe left open', async () => {
  const { spec } = nodeScriptSpec('process.stdin.on("data",()=>{});process.stdin.on("end",()=>process.stdout.write("eof"))')
  const ops = createRobustBashOperations({ launch: spec, sessionLabel: 'test-spec-no-stdin' })
  const { out } = await execCollecting(ops, tmp())
  assert.equal(out, 'eof')
})

test('launch spec: on abort, onKill runs after the child is dead, with the kill token and the session scope; afterExit follows once', async () => {
  const kills: Array<{ token: string | undefined; scope: string; childAlive: boolean }> = []
  const exits: Array<{ token: string | undefined; scope: string }> = []
  let childPid = 0
  const { spec } = nodeScriptSpec(
    'process.stdout.write("pid:"+process.pid+"\\n");setInterval(()=>{},1000)',
    { killToken: 'tok-abort' },
    {
      onKill: async (token, scope) => { kills.push({ token, scope, childAlive: isAlivePid(childPid) }) },
      afterExit: (token, scope) => { exits.push({ token, scope }) },
    },
  )
  const ops = createRobustBashOperations({ launch: spec, sessionLabel: 'label-abort', sessionId: 'sess-abort' })
  const ac = new AbortController()
  const done = ops.exec('the-command', tmp(), {
    signal: ac.signal,
    onData: (d) => {
      const m = /pid:(\d+)/.exec(d.toString())
      if (m) { childPid = Number(m[1]); ac.abort() }
    },
  })
  await assert.rejects(() => done, /aborted/)
  await waitUntil(() => kills.length > 0, 10_000)
  assert.deepEqual(kills, [{ token: 'tok-abort', scope: 'code-session:sess-abort', childAlive: false }])
  assert.deepEqual(exits, [{ token: 'tok-abort', scope: 'code-session:sess-abort' }])
})

test('launch spec: afterExit runs once on a normal exit, and onKill never does', async () => {
  const exits: Array<{ token: string | undefined; scope: string }> = []
  let killed = 0
  const { spec } = nodeScriptSpec('process.stdout.write("ok")', { killToken: 'tok-normal' }, {
    onKill: async () => { killed++ },
    afterExit: (token, scope) => { exits.push({ token, scope }) },
  })
  const ops = createRobustBashOperations({ launch: spec, sessionLabel: 'sess-normal' })
  const { exitCode } = await execCollecting(ops, tmp())
  assert.equal(exitCode, 0)
  assert.deepEqual(exits, [{ token: 'tok-normal', scope: 'code-session:sess-normal' }])
  assert.equal(killed, 0)
})

test('launch spec: a failing afterExit is warned about, never thrown into the command\'s result', async () => {
  const { spec } = nodeScriptSpec('process.stdout.write("ok")', {}, {
    afterExit: () => { throw new Error('afterExit broke') },
  })
  const ops = createRobustBashOperations({ launch: spec, sessionLabel: 'test-after-exit-throws' })
  const { exitCode } = await execCollecting(ops, tmp())
  assert.equal(exitCode, 0)
})

test('launch spec: a failing onKill is warned about; Stop still reports aborted', async () => {
  let onKillRan = false
  const { spec } = nodeScriptSpec('process.stdout.write("ready");setInterval(()=>{},1000)', {}, {
    onKill: async () => { onKillRan = true; throw new Error('onKill broke') },
  })
  const ops = createRobustBashOperations({ launch: spec, sessionLabel: 'test-on-kill-throws' })
  const ac = new AbortController()
  const done = ops.exec('the-command', tmp(), { signal: ac.signal, onData: () => ac.abort() })
  await assert.rejects(() => done, /aborted/)
  await waitUntil(() => onKillRan, 10_000)
  assert.equal(onKillRan, true)
})

test('launch spec: a build that throws rejects exec with its message and spawns nothing', async () => {
  let afterExitCalls = 0
  const spec: ShellLaunchSpec = {
    ref: 'pwsh',
    family: 'powershell',
    build: () => { throw new Error('This command is too long for PowerShell') },
    afterExit: () => { afterExitCalls++ },
    describe: null,
  }
  const ops = createRobustBashOperations({ launch: spec, sessionLabel: 'test-build-throws' })
  await assert.rejects(() => execCollecting(ops, tmp()), /This command is too long for PowerShell/)
  assert.equal(afterExitCalls, 0)
})

/** A stand-in for the WMI PowerShell process: never closes unless `output` is given, records kill(). */
function fakePowerShell(output?: string) {
  const calls: Array<{ file: string; args: readonly string[] }> = []
  let killed = 0
  const fake = ((file: string, args: readonly string[]) => {
    calls.push({ file, args })
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: () => { killed++; return true } })
    if (output !== undefined) {
      setImmediate(() => { proc.stdout.emit('data', Buffer.from(output)); proc.emit('close', 0) })
    }
    return proc
  }) as unknown as typeof spawn
  return { fake, calls, killedCount: () => killed }
}

test('WMI probe: a PowerShell that never answers is given up on at the bound, killed by its own handle, and yields no pids', async (t) => {
  const ps = fakePowerShell()
  _setWmiProbe({ spawn: ps.fake, timeoutMs: 50 })
  t.after(() => _setWmiProbe(null))
  const start = Date.now()
  const pids = await _probeDescendantsViaWmiForTest(4242)
  assert.deepEqual(pids, [])
  assert.ok(Date.now() - start < 2000, `resolved after ${Date.now() - start} ms`)
  assert.equal(ps.killedCount(), 1)
})

test('WMI probe: a PowerShell that answers yields its output as unique pids, and is not killed', async (t) => {
  const ps = fakePowerShell('123\r\n456\n123\nnot-a-pid\n')
  _setWmiProbe({ spawn: ps.fake })
  t.after(() => _setWmiProbe(null))
  const pids = await _probeDescendantsViaWmiForTest(4242)
  assert.deepEqual(pids, [123, 456])
  assert.equal(ps.calls[0].file, 'powershell')
  assert.equal(ps.killedCount(), 0)
})

test('WMI probe: the spawn is bounded at 10 s', async (t) => {
  let options: { timeout?: number } | undefined
  const fake = ((_file: string, _args: readonly string[], o: { timeout?: number }) => {
    options = o
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: () => true })
    setImmediate(() => proc.emit('close', 0))
    return proc
  }) as unknown as typeof spawn
  _setWmiProbe({ spawn: fake })
  t.after(() => _setWmiProbe(null))
  await _probeDescendantsViaWmiForTest(4242)
  assert.equal(options?.timeout, 10_000)
})

async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25))
}
