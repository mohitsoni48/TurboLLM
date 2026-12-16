// Start listeners (ADR-501): whatever holds VRAM beside the engines (a GPU whisper-server) gives it back before any
// engine starts, on any Manager. No test here opens a port: the fake engine has no binary, so every start fails with
// `no_active_engine` just after the listeners ran and before a port would be allocated.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { ConfigStore } from '../config/config'
import { tmpDir } from '../test-support/tmp'
import { Manager, type StartListener, type StartOpts } from './manager'

const removals: Array<() => void> = []
afterEach(() => { while (removals.length) removals.pop()!() })

function listen(fn: StartListener): () => void {
  const remove = Manager.addStartListener(fn)
  removals.push(remove)
  return remove
}

function noBinaryOpts(): StartOpts {
  return {
    engine: { id: 'test', name: 'Fake Engine', binPath: '', kind: 'llama-server', version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '' },
    model: { key: 'm', name: 'Fake Model', quant: 'Q4', ctx: 4096, vision: false },
    modelPath: join(tmpDir('tllm-start-listener-'), 'not-there.gguf'),
    extraArgs: [],
  }
}

function manager(): Manager {
  return new Manager(ConfigStore.load(join(tmpDir('tllm-start-listener-'), 'config.json')))
}

test('a listener runs inside a load, after its beforeStart hook and before the start goes on', async () => {
  const events: string[] = []
  listen(async () => { events.push('listener') })
  await assert.rejects(manager().load(noBinaryOpts(), { beforeStart: async () => { events.push('beforeStart') } }), /no_active_engine/)
  assert.deepEqual(events, ['beforeStart', 'listener'])
})

test('a listener runs inside start() too', async () => {
  let ran = 0
  listen(async () => { ran++ })
  await assert.rejects(manager().start(noBinaryOpts()), /no_active_engine/)
  assert.equal(ran, 1)
})

test('every listener runs, one after the other', async () => {
  const events: string[] = []
  listen(async () => { events.push('first-begin'); await new Promise((r) => setTimeout(r, 20)); events.push('first-end') })
  listen(async () => { events.push('second') })
  await assert.rejects(manager().load(noBinaryOpts()), /no_active_engine/)
  assert.deepEqual(events, ['first-begin', 'first-end', 'second'])
})

test('a listener that throws is logged and does not stop the start or the listeners after it', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  let after = 0
  listen(async () => { throw new Error('whisper would not stop') })
  listen(async () => { after++ })
  await assert.rejects(manager().load(noBinaryOpts()), /no_active_engine/)
  assert.equal(after, 1)
  assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes('whisper would not stop')))
})

test('the function addStartListener returns removes the listener', async () => {
  let ran = 0
  const remove = listen(async () => { ran++ })
  remove()
  await assert.rejects(manager().load(noBinaryOpts()), /no_active_engine/)
  assert.equal(ran, 0)
})

test('listeners are shared by every Manager', async () => {
  let ran = 0
  listen(async () => { ran++ })
  await assert.rejects(manager().load(noBinaryOpts()), /no_active_engine/)
  await assert.rejects(manager().load(noBinaryOpts()), /no_active_engine/)
  assert.equal(ran, 2)
})

test('runStartListeners on its own runs them', async () => {
  let ran = 0
  listen(async () => { ran++ })
  await Manager.runStartListeners()
  assert.equal(ran, 1)
})

test('runStartListeners reports VRAM freed when any listener freed some, and none when every listener freed nothing', async () => {
  const nothingFreed = listen(async () => false)
  listen(async () => {})
  assert.equal(await Manager.runStartListeners(), false)
  nothingFreed()
  listen(async () => true)
  assert.equal(await Manager.runStartListeners(), true)
})

test('a listener that throws may have freed part of what it held, so runStartListeners reports VRAM freed', async (t) => {
  t.mock.method(console, 'warn', () => {})
  listen(async () => { throw new Error('whisper would not stop') })
  assert.equal(await Manager.runStartListeners(), true)
})

test('anyStarting is true while a load on any Manager is under way and false once it has settled', async () => {
  assert.equal(Manager.anyStarting(), false)
  let seenInside: boolean | undefined
  const load = manager().load(noBinaryOpts(), { beforeStart: async () => { seenInside = Manager.anyStarting() } })
  assert.equal(Manager.anyStarting(), true, 'from the moment the load is asked for')
  await assert.rejects(load, /no_active_engine/)
  assert.equal(seenInside, true)
  assert.equal(Manager.anyStarting(), false)
})

test('anyStarting counts a start() too, and stays true while a second load still waits for the gate', async () => {
  let releaseSecond!: () => void
  const secondHeld = new Promise<void>((r) => { releaseSecond = r })
  const first = manager().start(noBinaryOpts(), { beforeStart: async () => { await new Promise((r) => setTimeout(r, 20)) } })
  const second = manager().load(noBinaryOpts(), { beforeStart: () => secondHeld })
  await assert.rejects(first, /no_active_engine/)
  assert.equal(Manager.anyStarting(), true, 'the second load has not settled')
  releaseSecond()
  await assert.rejects(second, /no_active_engine/)
  assert.equal(Manager.anyStarting(), false)
})
