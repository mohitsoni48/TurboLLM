// The part of a whisper-server start before its process is spawned, with the port and the spawn faked: nothing here
// listens on a port or starts a process, so it runs where whisper-server.test.ts (a real fake process) cannot.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tmpDir } from '../test-support/tmp'
import { WhisperServer, WhisperStartCancelled, type WhisperLaunch, type WhisperServerOptions } from './whisper-server'

const launch: WhisperLaunch = { binPath: '/nowhere/whisper-server', modelPath: '/models/ggml-base.bin', gpu: true }

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

function pendingPortRig(opts: Partial<WhisperServerOptions> = {}) {
  const port = deferred<number>()
  const spawns: string[] = []
  const server = new WhisperServer({
    dataDir: tmpDir('tllm-whisper-gate-'),
    freePort: () => port.promise,
    spawn: ((bin: string) => { spawns.push(bin); throw new Error('nothing may be spawned here') }) as unknown as WhisperServerOptions['spawn'],
    ...opts,
  })
  return { server, spawns, givePort: () => port.resolve(4321) }
}

const isCut = (e: unknown) => e instanceof WhisperStartCancelled && e.message === 'whisper-server was stopped while it was starting.'

test('stop() while a start waits for its port cancels it: nothing is spawned and the start rejects as stopped', async () => {
  const r = pendingPortRig()
  const start = r.server.ensure(launch)
  assert.equal(r.server.state(), 'starting')
  await r.server.stop()
  r.givePort()
  await assert.rejects(start, isCut)
  assert.deepEqual(r.spawns, [])
  assert.equal(r.server.state(), 'stopped')
  assert.equal(r.server.error(), null)
})

test('a launch the start gate refuses right before its spawn spawns nothing and rejects as stopped', async () => {
  const asked: WhisperLaunch[] = []
  const r = pendingPortRig({ mayStart: (l) => { asked.push(l); return false } })
  const start = r.server.ensure(launch)
  r.givePort()
  await assert.rejects(start, isCut)
  assert.deepEqual(asked, [launch])
  assert.deepEqual(r.spawns, [])
  assert.equal(r.server.state(), 'stopped')
})
