// moshi.cpp (#391): its install route refuses until PersonaPlex's licence is accepted, since the model files users
// fetch may come from a GGUF conversion with no click-through of its own.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { ConfigStore } from '../config/config'
import { Registry } from '../engines/registry'
import type { Deps } from '../deps'
import { registerApi } from './routes'
import { tmpDir } from '../test-support/tmp'

function pinPlatform(t: TestContext, platform: NodeJS.Platform, arch: string): void {
  const p = process.platform
  const a = process.arch
  Object.defineProperty(process, 'platform', { value: platform })
  Object.defineProperty(process, 'arch', { value: arch })
  t.after(() => {
    Object.defineProperty(process, 'platform', { value: p })
    Object.defineProperty(process, 'arch', { value: a })
  })
}

function harness(t: TestContext) {
  const dir = tmpDir('tllm-moshi-install-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = ConfigStore.load(join(dir, 'config.json'))
  const started: string[] = []
  const d = {
    version: 'test',
    store,
    registry: new Registry(store),
    manager: { status: () => ({ state: 'stopped', model: null }), logPath: () => '', currentOpts: () => null },
    provision: {
      get: () => ({ active: false }),
      // Record that the build would start, then stop before it touches CMake or the network.
      start: (name: string) => { started.push(name); throw new Error('stop here') },
      fail: () => {},
    },
    build: { isActive: () => false, isEngineBuildActive: () => false },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)
  const post = (body?: unknown) => app.request('/api/v1/engines/moshi', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { post, started }
}

test('installing moshi.cpp without accepting PersonaPlex\'s licence is refused, and nothing starts', async (t) => {
  pinPlatform(t, 'linux', 'x64')
  const { post, started } = harness(t)
  for (const body of [undefined, {}, { acceptModelLicense: false }, { acceptModelLicense: 'yes' }]) {
    const res = await post(body)
    assert.equal(res.status, 400, JSON.stringify(body))
    const json = await res.json() as { error: { code: string; message: string } }
    assert.equal(json.error.code, 'license_not_accepted')
    assert.match(json.error.message, /NVIDIA Open Model License/)
  }
  assert.deepEqual(started, [])
})

test('installing moshi.cpp with the licence accepted starts the build', async (t) => {
  pinPlatform(t, 'linux', 'x64')
  const { post, started } = harness(t)
  try { await post({ acceptModelLicense: true }) } catch { /* the stub stops the build where it would start */ }
  assert.deepEqual(started, ['moshi-cpp'])
})
