// Turning Turbo Dive on lets something use this computer's mouse and keyboard, so a valid API key is not enough: only
// this computer may.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { Hono } from 'hono'
import { registerApi } from './routes'
import { ConfigStore } from '../config/config'
import { hashKey } from '../auth'
import type { Deps } from '../deps'
import { tmpDir } from '../test-support/tmp'

const RAW_KEY = 'tllm-turbodiveturbodiveturbodiveturbodi1'

function mk(remote: boolean) {
  const store = ConfigStore.load(join(tmpDir('tllm-dive-setting-'), 'config.json'))
  store.update((c) => {
    c.apiKeys.push({ id: 'k1', name: 'mine', hash: hashKey(RAW_KEY), prefix: RAW_KEY.slice(0, 12), createdAt: '', lastUsedAt: null })
    if (remote) c.daemon.lanBind = true
  })
  const turned: boolean[] = []
  const app = new Hono()
  registerApi(app, { version: 'test', store, manager: { status: () => ({ state: 'stopped', model: null }) }, dive: { turn: async (on: boolean) => { turned.push(on) }, isInstalled: () => true } } as unknown as Deps)
  const patch = (dive: boolean) => app.request('/api/v1/settings', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-TurboLLM-Auth': RAW_KEY }, body: JSON.stringify({ experimental: { dive } }),
  })
  return { store, turned, patch }
}

test('another device cannot turn Turbo Dive on, even with a valid API key', async () => {
  const { store, turned, patch } = mk(true)
  const res = await patch(true)
  assert.equal(res.status, 403)
  const { error } = (await res.json()) as { error: { code: string; message: string; field: string } }
  assert.deepEqual([error.code, error.field], ['host_only', 'experimental.dive'])
  assert.equal(error.message, 'Turbo Dive can only be turned on from the computer it controls.')
  assert.equal(store.snapshot().daemon.experimental.dive, false)
  assert.deepEqual(turned, [])
})

test('with a key it may repeat what is stored, or turn it off', async () => {
  const { store, patch } = mk(true)
  store.update((c) => { c.daemon.experimental.dive = true })
  assert.equal((await patch(true)).status, 200)
  assert.equal((await patch(false)).status, 200)
  assert.equal(store.snapshot().daemon.experimental.dive, false)
})

test('this computer turns it on', async () => {
  const { store, patch } = mk(false)
  assert.equal((await patch(true)).status, 200)
  assert.equal(store.snapshot().daemon.experimental.dive, true)
})
