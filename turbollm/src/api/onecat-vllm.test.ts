// 1Cat-vLLM (#346): the vllm-kind fork that installs into engines/1cat-vllm/venv.
// Covers the REAL engineInstallDir (stock vs fork folder), the ?variant=1cat install route and its
// platform 400, and the catalog's `enabled` flag when both vllm engines are registered.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Hono } from 'hono'
import { ConfigStore, type Engine } from '../config/config'
import { Registry } from '../engines/registry'
import { isOneCatVllm } from '../engines/onecat-vllm'
import type { Deps } from '../deps'
import { registerApi } from './routes'
import { engineInstallDir } from './engine-manage-routes'
import { tmpDir } from '../test-support/tmp'

const vllmEngine = (version: string, id: string): Engine => ({
  id, name: id, binPath: '/venv/bin/python', kind: 'vllm', version, capabilities: { kvTypes: [], flags: [] }, addedAt: '2026-01-01T00:00:00Z',
} as Engine)
const stock = vllmEngine('vllm 0.11.0', 'vllm')
const fork = vllmEngine('1cat-vllm 1.5.4+cu128', '1cat')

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

function harness(engines: Engine[] = []) {
  const dir = tmpDir('tllm-1cat-')
  const store = ConfigStore.load(join(dir, 'config.json'))
  store.update((c) => { c.engines.push(...engines) })
  const started: string[] = []
  const d = {
    version: 'test',
    store,
    registry: new Registry(store),
    manager: { status: () => ({ state: 'stopped', model: null }), logPath: () => '', currentOpts: () => null },
    provision: {
      get: () => ({ active: false }),
      // Record the distribution, then stop the background install before it touches uv or the network.
      start: (name: string) => { started.push(name); throw new Error('stop here') },
      fail: () => {},
    },
    build: { isActive: () => false, isEngineBuildActive: () => false },
  } as unknown as Deps
  const app = new Hono()
  registerApi(app, d)
  return { app, started, enginesRoot: join(store.dir(), 'engines'), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('isOneCatVllm tells the fork from stock vLLM', () => {
  assert.equal(isOneCatVllm(fork), true)
  assert.equal(isOneCatVllm(stock), false)
  assert.equal(isOneCatVllm({ kind: 'sglang', version: '1cat-vllm 1.0' }), false)
  assert.equal(isOneCatVllm({ kind: 'vllm', version: undefined as unknown as string }), false)
})

test('engineInstallDir: stock vLLM purges engines/vllm/venv, the fork engines/1cat-vllm/venv', () => {
  const root = join(tmpDir('tllm-1cat-dir-'), 'engines')
  assert.equal(engineInstallDir(stock, root), join(root, 'vllm', 'venv'))
  assert.equal(engineInstallDir(fork, root), join(root, '1cat-vllm', 'venv'))
})

test('POST /engines/vllm?variant=1cat refuses a non-Linux or non-x64 host with 400', async (t) => {
  for (const [platform, arch] of [['win32', 'x64'], ['darwin', 'arm64'], ['linux', 'arm64']] as const) {
    pinPlatform(t, platform, arch)
    const h = harness()
    try {
      const res = await h.app.request('/api/v1/engines/vllm?variant=1cat', { method: 'POST' })
      assert.equal(res.status, 400, `${platform}/${arch}`)
      const body = (await res.json()) as { error?: { code: string } }
      assert.equal(body.error?.code, 'unsupported_platform')
      assert.deepEqual(h.started, [], 'no install starts')
    } finally {
      h.cleanup()
    }
  }
})

test('POST /engines/vllm?variant=1cat on Linux x64 starts the 1cat-vllm install', async (t) => {
  pinPlatform(t, 'linux', 'x64')
  const h = harness()
  try {
    const res = await h.app.request('/api/v1/engines/vllm?variant=1cat', { method: 'POST' })
    assert.equal(res.status, 202)
    assert.deepEqual(await res.json(), { accepted: true, engine: '1cat-vllm' })
    assert.deepEqual(h.started, ['1cat-vllm'])
    const plain = await h.app.request('/api/v1/engines/vllm', { method: 'POST' })
    assert.deepEqual(await plain.json(), { accepted: true, engine: 'vllm' })
    assert.deepEqual(h.started, ['1cat-vllm', 'vllm'])
  } finally {
    h.cleanup()
  }
})

interface CatalogItem { id: string; enabled?: boolean }
async function enabledOf(engines: Engine[]): Promise<Record<string, boolean | undefined>> {
  const h = harness(engines)
  try {
    const res = await h.app.request('/api/v1/engines/catalog')
    assert.equal(res.status, 200)
    const body = (await res.json()) as { engines: CatalogItem[] }
    const pick = (id: string) => body.engines.find((e) => e.id === id)?.enabled
    return { vllm: pick('vllm'), '1cat-vllm': pick('1cat-vllm') }
  } finally {
    h.cleanup()
  }
}

test('GET /engines/catalog: each vllm card is enabled only by its own registered engine', async () => {
  assert.deepEqual(await enabledOf([stock, fork]), { vllm: true, '1cat-vllm': true })
  assert.deepEqual(await enabledOf([stock]), { vllm: true, '1cat-vllm': false })
  assert.deepEqual(await enabledOf([fork]), { vllm: false, '1cat-vllm': true })
})
