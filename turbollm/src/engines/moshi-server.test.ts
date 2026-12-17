// native/moshi/server.mjs driven with a fake worker (moshi-fake-worker.mjs) that speaks the real worker's
// stdin/stdout protocol, so these run on every OS without moshi.cpp or a model.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { tmpDir } from '../test-support/tmp'

const SERVER = fileURLToPath(new URL('../../native/moshi/server.mjs', import.meta.url))
const FAKE = fileURLToPath(new URL('./moshi-fake-worker.mjs', import.meta.url))

interface Started { port: number; proc: ChildProcess; log: string; root: string; stderr: () => string }
type Ev = { pid: number; event: string; persona?: string; pcmBytes?: number; frames?: number; args?: string[] }

async function freePort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  const addr = s.address()
  await new Promise<void>((r) => s.close(() => r()))
  return typeof addr === 'object' && addr ? addr.port : 0
}

function events(log: string): Ev[] {
  if (!existsSync(log)) return []
  return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Ev)
}

async function until(fn: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting for ' + what)
    await new Promise((r) => setTimeout(r, 25))
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

async function start(t: TestContext, env: Record<string, string> = {}, waitListening = true): Promise<Started> {
  const root = tmpDir('turbollm-moshi-server-')
  const tmp = join(root, 'tmp')
  const cwd = join(root, 'cwd')
  mkdirSync(tmp)
  mkdirSync(cwd)
  const log = join(root, 'events.log')
  const port = await freePort()
  let err = ''
  const proc = spawn(process.execPath, [SERVER, String(port), join(root, 'model.gguf'), process.execPath, FAKE], {
    cwd, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, FAKE_LOG: log, ...env },
  })
  proc.stderr!.on('data', (d) => { err += d })
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const exited = new Promise((r) => proc.once('exit', r))
      proc.kill()
      await exited
    }
    rmSync(root, { recursive: true, force: true })
  })
  if (waitListening) await until(() => err.includes('MOSHI_SERVER_LISTENING'), 'the server to listen')
  return { port, proc, log, root, stderr: () => err }
}

function post(port: number, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/audio-reply`, {
    method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
}

const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0])
const turn = { pcm: pcm.toString('base64'), persona: 'Be brief.', maxFrames: 9999 }

test('moshi server: readiness only after the worker prints MOSHI_READY', async (t) => {
  const s = await start(t, { FAKE_READY_MS: '1500' }, false)
  await until(() => events(s.log).some((e) => e.event === 'spawn'), 'the worker to spawn')
  await assert.rejects(fetch(`http://127.0.0.1:${s.port}/health`), 'no listener before MOSHI_READY')
  await until(() => s.stderr().includes('MOSHI_SERVER_LISTENING'), 'the server to listen')
  assert.ok(events(s.log).some((e) => e.event === 'ready'))
  assert.equal((await fetch(`http://127.0.0.1:${s.port}/health`)).status, 200)
  assert.match(s.stderr(), /loading log line/, 'worker stdout before MOSHI_READY reaches the engine log')
})

test('moshi server: a worker that dies while loading stops the supervisor', async (t) => {
  const s = await start(t, { FAKE_MODE: 'fail' }, false)
  const code = s.proc.exitCode ?? (await new Promise((r) => s.proc.once('exit', r)))
  assert.notEqual(code, 0)
})

test('moshi server: a turn goes over the worker pipes, writes no files, caps frames and preloads the next worker', async (t) => {
  const s = await start(t)
  const res = await post(s.port, turn)
  assert.equal(res.status, 200)
  const body = (await res.json()) as { pcm: string; text: string }
  assert.deepEqual(Buffer.from(body.pcm, 'base64'), pcm)
  assert.equal(body.text, ' frames=250 persona=Be brief.')
  const first = events(s.log).find((e) => e.event === 'turn')!
  assert.deepEqual({ persona: first.persona, pcmBytes: first.pcmBytes, frames: first.frames }, { persona: 'Be brief.', pcmBytes: 8, frames: 250 })
  // The next worker is started in the finally, so the model is loaded before the next turn.
  await until(() => events(s.log).filter((e) => e.event === 'ready').length === 2, 'the next worker to load')
  const spawns = events(s.log).filter((e) => e.event === 'spawn')
  assert.equal(spawns.length, 2)
  assert.equal(spawns[0].args!.at(-1), join(s.root, 'model.gguf'))
  // Nothing lands in the OS temp folder or the working directory, during the turn or after.
  assert.deepEqual(readdirSync(join(s.root, 'tmp')), [])
  assert.deepEqual(readdirSync(join(s.root, 'cwd')), [])
  assert.equal((await post(s.port, turn)).status, 200)
})

test('moshi server: 409 while a turn runs, and a cancel kills the worker', async (t) => {
  const s = await start(t, { FAKE_MODE: 'hang' })
  const ac = new AbortController()
  const first = post(s.port, turn, ac.signal).catch((e: Error) => e)
  await until(() => events(s.log).some((e) => e.event === 'turn'), 'the worker to receive the turn')
  const busy = await post(s.port, turn)
  assert.equal(busy.status, 409)
  assert.match(((await busy.json()) as { error: string }).error, /already running/)
  const pid = events(s.log).find((e) => e.event === 'turn')!.pid
  assert.ok(alive(pid))
  ac.abort()
  assert.ok((await first) instanceof Error)
  await until(() => !alive(pid), 'the cancelled worker to exit')
  // The slot is free again and a fresh worker is loaded for it.
  await until(() => events(s.log).filter((e) => e.event === 'ready').length === 2, 'the next worker to load')
})

test('moshi server: refuses recordings over 30 seconds, oversize bodies and long personas with clear messages', async (t) => {
  const s = await start(t)
  const long = await post(s.port, { ...turn, pcm: Buffer.alloc(30 * 24000 * 2 + 2).toString('base64') })
  assert.equal(long.status, 413)
  assert.match(((await long.json()) as { error: string }).error, /limited to 30 seconds/)
  const huge = await post(s.port, { ...turn, pcm: 'A'.repeat(3 * 1024 * 1024) }).catch((e: Error) => e)
  if (!(huge instanceof Error)) assert.equal(huge.status, 413)
  const persona = await post(s.port, { ...turn, persona: 'x'.repeat(201) })
  assert.equal(persona.status, 400)
  assert.match(((await persona.json()) as { error: string }).error, /persona is limited to 200 bytes/)
  assert.equal(events(s.log).filter((e) => e.event === 'turn').length, 0, 'no refused turn reaches the worker')
  assert.equal((await post(s.port, turn)).status, 200, 'a refusal does not wedge the busy flag')
})

test('moshi server: a turn sent as soon as the last reply arrives waits for the old worker, not a 409', async (t) => {
  const s = await start(t, { FAKE_SLOW_EXIT: '1' })
  assert.equal((await post(s.port, turn)).status, 200)
  const second = await post(s.port, turn)
  assert.equal(second.status, 200, 'the second turn is served once the first worker has gone')
  const turns = events(s.log).filter((e) => e.event === 'turn')
  assert.equal(new Set(turns.map((e) => e.pid)).size, 2, 'each turn ran in its own worker')
})

test('moshi server: a loaded worker that dies while idle is replaced before the next turn', async (t) => {
  const s = await start(t, { FAKE_MODE: 'die-idle' })
  await until(() => events(s.log).some((e) => e.event === 'died'), 'the idle worker to die')
  await until(() => events(s.log).filter((e) => e.event === 'ready').length === 2, 'a replacement worker to load')
  assert.match(s.stderr(), /exited while idle/)
  const res = await post(s.port, turn)
  assert.equal(res.status, 200, 'the next turn uses the replacement, not the dead worker')
})

test('moshi server: stray worker output without a newline does not corrupt the protocol', async (t) => {
  const s = await start(t, { FAKE_NOISE: '1' })
  const res = await post(s.port, turn)
  assert.equal(res.status, 200)
  assert.deepEqual(Buffer.from(((await res.json()) as { pcm: string }).pcm, 'base64'), pcm)
  assert.match(s.stderr(), /stray library output/, 'the stray output still reaches the engine log')
})

test('moshi server: a killed supervisor takes its worker with it', async (t) => {
  const s = await start(t)
  const pid = events(s.log).find((e) => e.event === 'spawn')!.pid
  const exited = new Promise((r) => s.proc.once('exit', r))
  s.proc.kill('SIGKILL')
  await exited
  await until(() => !alive(pid), 'the orphaned worker to see EOF and exit')
})
