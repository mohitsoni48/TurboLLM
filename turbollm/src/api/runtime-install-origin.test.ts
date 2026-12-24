// What the web banner needs from the daemon to offer a Retry for a failed engine install.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'
import { ConfigStore, type Engine } from '../config/config'
import type { Deps } from '../deps'
import { LLAMA_BUILD, availableBackends } from '../engines/download'
import { ProvisionState } from '../engines/provision-state'
import { Registry } from '../engines/registry'
import { tmpDir } from '../test-support/tmp'
import { registerApi } from './routes'

type StartArgs = Parameters<ProvisionState['start']>

function harness(provision: unknown) {
  const store = ConfigStore.load(join(tmpDir('tllm-run-kind-'), 'config.json'))
  const d = {
    version: 'test',
    store,
    registry: new Registry(store),
    manager: { status: () => ({ state: 'stopped', model: null }), logPath: () => '', currentOpts: () => null },
    modelRouter: { aliveSlots: () => [] },
    scanner: { get: () => undefined },
    provision,
    build: { isActive: () => false, isEngineBuildActive: () => false },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)
  return { app, store }
}

// A retry that finds the build on disk starts no run, so nothing replaced the old failure: it came back with every page
// load, over a working engine.
test('installing a backend that is already on disk clears the failure it answers', async () => {
  const backend = availableBackends()[0]!
  const provision = new ProvisionState()
  const { app, store } = harness(provision)
  const dir = join(store.dir(), 'engines', `llama.cpp-${LLAMA_BUILD}-${backend.id}`)
  const binPath = join(dir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server')
  mkdirSync(dir, { recursive: true })
  writeFileSync(binPath, '')
  writeFileSync(join(dir, '.turbollm-provisioned'), '{}')
  // Registered already, so the route probes nothing.
  const engine: Engine = {
    id: 'e1', name: 'llama.cpp', binPath, kind: 'llama-server', version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '',
  }
  store.update((c) => { c.engines.push(engine) })
  provision.start(backend.id, 'seed')
  provision.fail('Could not download a default engine.')

  const res = await app.request('/api/v1/engines/backends/install', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backend: backend.id }),
  })
  assert.equal(((await res.json()) as { alreadyInstalled?: boolean }).alreadyInstalled, true)
  assert.equal(provision.get().phase, 'idle')
})

// The uv/pip engines install and update through one route and one telemetry trigger (runtime_env), so each route says
// which of the two it runs: the banner repeats a failed install, never a failed update.
for (const engine of ['vllm', 'sglang', 'litert-lm', 'laya', 'mlx', 'rapid-mlx', 'mlx-vlm']) {
  test(`POST /engines/${engine} says whether it installs or updates`, async (t) => {
    const platform = process.platform
    if (engine.includes('mlx')) Object.defineProperty(process, 'platform', { value: 'darwin' })
    t.after(() => Object.defineProperty(process, 'platform', { value: platform }))
    const started: StartArgs[] = []
    const { app } = harness({
      get: () => ({ active: false }),
      // Record the run, then stop the background install before it touches uv or the network.
      start: (...args: StartArgs) => { started.push(args); throw new Error('stop here') },
      fail: () => {},
    })
    await app.request(`/api/v1/engines/${engine}`, { method: 'POST' })
    await app.request(`/api/v1/engines/${engine}?update=1`, { method: 'POST' })
    assert.deepEqual(started, [[engine, 'runtime_env', 'install'], [engine, 'runtime_env', 'update']])
  })
}
