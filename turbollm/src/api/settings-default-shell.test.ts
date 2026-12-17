// PATCH /api/v1/settings for code.defaultShell (ADR-491, G-2). The setting is host-only, so a remote caller needs an
// API key to change it; a custom: path is stricter still, settable as the default only from the computer running
// TurboLLM, because a key holder must not be able to point every new Code session at a program of their choosing.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { Hono } from 'hono'
import { registerApi } from './routes'
import { ConfigStore } from '../config/config'
import { hashKey } from '../auth'
import type { Deps } from '../deps'
import { tmpDir } from '../test-support/tmp'

const RAW_KEY = 'tllm-defaultshelldefaultshelldefaultshe1'
const CUSTOM_SHELL = process.platform === 'win32' ? 'custom:C:\\tools\\bash.exe' : 'custom:/bin/bash'

type Caller = 'local' | 'remote-with-key' | 'remote-without-key'

/** A remote caller is an open-LAN peer: app.request() carries no TCP connection, so isLoopback fails closed and only
 *  a presented key passes hostGate (as in settings-speech-to-text.test.ts). */
function mk(caller: Caller) {
  const store = ConfigStore.load(join(tmpDir('tllm-default-shell-route-'), 'config.json'))
  store.update((c) => {
    c.apiKeys.push({ id: 'k1', name: 'mine', hash: hashKey(RAW_KEY), prefix: RAW_KEY.slice(0, 12), createdAt: '', lastUsedAt: null })
    if (caller !== 'local') { c.daemon.lanBind = true; c.daemon.requireApiKey = false }
  })
  const app = new Hono()
  registerApi(app, { version: 'test', store, manager: { status: () => ({ state: 'stopped', model: null }) } } as unknown as Deps)
  const keyHeader: Record<string, string> = caller === 'remote-with-key' ? { 'X-TurboLLM-Auth': RAW_KEY } : {}
  const patchDefaultShell = (defaultShell: string) => app.request('/api/v1/settings', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', ...keyHeader }, body: JSON.stringify({ code: { defaultShell } }),
  })
  return { store, patchDefaultShell }
}

async function errorOf(res: Response): Promise<{ code: string; message: string; field: string }> {
  return ((await res.json()) as { error: { code: string; message: string; field: string } }).error
}

test('a remote caller with a key cannot make a custom path the default, and the config is unchanged', async () => {
  const { store, patchDefaultShell } = mk('remote-with-key')
  const res = await patchDefaultShell(CUSTOM_SHELL)
  assert.equal(res.status, 403)
  const error = await errorOf(res)
  assert.equal(error.code, 'host_only')
  assert.equal(error.field, 'code.defaultShell')
  assert.equal(error.message, 'A custom shell path can only be set as the default from the computer running TurboLLM.')
  assert.equal(store.snapshot().code.defaultShell, 'auto')
})

test('a remote caller with a key can set a detected shell as the default', async () => {
  const { store, patchDefaultShell } = mk('remote-with-key')
  assert.equal((await patchDefaultShell('wsl:Arch')).status, 200)
  assert.equal(store.snapshot().code.defaultShell, 'wsl:Arch')
})

test('the host can make a custom path the default', async () => {
  const { store, patchDefaultShell } = mk('local')
  assert.equal((await patchDefaultShell(CUSTOM_SHELL)).status, 200)
  assert.equal(store.snapshot().code.defaultShell, CUSTOM_SHELL)
})

test('a remote caller with a key may echo the stored custom default unchanged', async () => {
  const { store, patchDefaultShell } = mk('remote-with-key')
  store.update((c) => { c.code.defaultShell = CUSTOM_SHELL })
  assert.equal((await patchDefaultShell(CUSTOM_SHELL)).status, 200)
  assert.equal(store.snapshot().code.defaultShell, CUSTOM_SHELL)
})

test('a remote caller without a key gets the existing api_key_required refusal for any change', async () => {
  const { store, patchDefaultShell } = mk('remote-without-key')
  for (const defaultShell of ['wsl:Arch', CUSTOM_SHELL]) {
    const res = await patchDefaultShell(defaultShell)
    assert.equal(res.status, 403, defaultShell)
    assert.equal((await errorOf(res)).code, 'api_key_required', defaultShell)
  }
  assert.equal(store.snapshot().code.defaultShell, 'auto')
})
