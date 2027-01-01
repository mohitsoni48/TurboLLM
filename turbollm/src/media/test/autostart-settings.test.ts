// flow:mgen-start-settings (daemon half) and contract:mgen-start-settings-local-only (checks.md): the ComfyUI start
// command and working folder are stored with the ComfyUI settings, empty on a fresh configuration, and read back
// character for character after a restart (MGEN-C-003.7, MGEN-C-110); only a client on this computer may change them,
// whatever a remote, LAN or Turbo Link credential is granted (MGEN-C-003.8, MGEN-C-111, vectors mgen_access
// ac-023 to ac-026). The settings route is GET/PATCH /api/v1/settings with `comfyui.startCommand` and
// `comfyui.workingFolder` (plan section 5, settings_read); a link token writes through the façade's
// PATCH /api/link/v1/config. The Settings screen half of MGEN-C-003.7 is the web tests'.
//
// Non-local callers are sent through the daemon's real app (createApp) with the socket a LAN peer or the remote-access
// ingress would present, as src/server.systemone-job.test.ts does: a LAN browser arrives from a LAN address with a
// Host naming this machine's LAN address; a remote-access browser arrives on the ingress port.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-timeout=180000 src/media/test/autostart-settings.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { generateApiKey, provisionRemoteApiKey } from '../../auth'
import type { LinkCapability } from '../../link/types'
import { createApp } from '../../server'
import { ComfyLauncher } from './test-support/autostart-launcher'
import { fullGrant } from './test-support/forward-pair'
import { restartMediaDaemon } from './test-support/forward-restart'
import { bootMediaDaemon, type MediaDaemon } from './test-support/media-daemon'

/** A start command with two spaces in a row and a quoted argument holding spaces: kept exactly as typed. */
const TYPED_COMMAND = '"/opt/Comfy UI/venv/bin/python"  main.py --listen 127.0.0.1 --port 8188 --extra-model-paths-config "my models.yaml"'
const INGRESS_PORT = 6997
const LAN_PEER = '192.168.1.50'
const LAN_HOST = '192.168.1.20'

interface StartFields {
  startCommand: unknown
  workingFolder: unknown
}

async function storedStartFields(daemon: MediaDaemon): Promise<StartFields> {
  const settings = await daemon.client.settings()
  assert.equal(settings.status, 200, `settings read answered ${settings.status}`)
  const comfyui = (settings.body.comfyui ?? {}) as Record<string, unknown>
  return { startCommand: comfyui.startCommand, workingFolder: comfyui.workingFolder }
}

test('MGEN-C-003.7 the start command and working folder are empty on a fresh configuration, stored with the ComfyUI settings and unchanged after a restart', async () => {
  const launcher = ComfyLauncher.create()
  let daemon = await bootMediaDaemon({ backend: 'comfyui' })
  try {
    assert.deepEqual(await storedStartFields(daemon), { startCommand: '', workingFolder: '' }, 'both fields exist and are empty on a fresh configuration')

    const saved = await daemon.client.patchSettings({ comfyui: { startCommand: TYPED_COMMAND, workingFolder: launcher.folder } })
    assert.equal(saved.status, 200, `the local save answered ${saved.status}: ${JSON.stringify(saved.body)}`)

    // close() of the running daemon stands in for both the restart and the hard kill of the method.
    daemon = await restartMediaDaemon(daemon)
    assert.deepEqual(
      await storedStartFields(daemon),
      { startCommand: TYPED_COMMAND, workingFolder: launcher.folder },
      'read back after the restart character for character',
    )
    const onDisk = JSON.parse(readFileSync(join(daemon.dataDir, 'config.json'), 'utf8')) as { comfyui?: Record<string, unknown> }
    assert.equal(onDisk.comfyui?.startCommand, TYPED_COMMAND, 'stored with the ComfyUI settings')
    assert.equal(onDisk.comfyui?.workingFolder, launcher.folder, 'stored with the ComfyUI settings')
  } finally {
    await daemon.stop()
  }
})

/** A request as a non-local client sends it, through `app`, arriving on `socket`. */
async function patchFrom(
  app: ReturnType<typeof createApp>,
  path: string,
  body: unknown,
  headers: Record<string, string>,
  socket: { localPort: number; remoteAddress: string },
): Promise<{ status: number; text: string }> {
  const init = { method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }
  const env = { incoming: { socket: { ...socket, remotePort: 55555, remoteFamily: 'IPv4' } } }
  const res = await app.request(path, init, env as never)
  return { status: res.status, text: (await res.text()).slice(0, 300) }
}

/** The daemon's app as remote access serves it: the same deps, with an ingress port the request can arrive on. */
function remoteAccessApp(daemon: MediaDaemon): ReturnType<typeof createApp> {
  const remote = {
    ingressPort: () => INGRESS_PORT,
    activeProvider: () => 'cloudflare-quick',
    url: () => 'https://quick-tunnel.trycloudflare.com',
    state: () => ({ kind: 'connected' }),
  }
  return createApp({ ...daemon.deps, remote } as unknown as typeof daemon.deps)
}

test('MGEN-C-003.8 remote, LAN and Turbo Link clients are refused a change of the start command or working folder even with config write', async () => {
  const launcher = ComfyLauncher.create()
  const ownerKey = generateApiKey()
  const linkKey = generateApiKey()
  const daemon = await bootMediaDaemon({
    backend: 'comfyui',
    configure: (c) => {
      c.daemon.experimental.turboLink = true
      const now = new Date().toISOString()
      c.apiKeys.push({ id: 'owner', name: 'owner', hash: ownerKey.hash, prefix: ownerKey.prefix, createdAt: now, lastUsedAt: null })
      c.apiKeys.push({
        id: 'link-l1',
        name: 'link:L1',
        hash: linkKey.hash,
        prefix: linkKey.prefix,
        createdAt: now,
        lastUsedAt: null,
        grant: { kind: 'link', capabilities: fullGrant() as LinkCapability[] },
      })
    },
  })
  try {
    const remoteToken = provisionRemoteApiKey(daemon.deps, { kind: 'remote', capabilities: ['config:read', 'config:write', 'media:generate'] as LinkCapability[] })
    const saved = { startCommand: TYPED_COMMAND, workingFolder: launcher.folder }
    await daemon.client.patchSettings({ comfyui: saved })
    daemon.deps.store.update((c) => {
      c.daemon.lanBind = true
      c.daemon.requireApiKey = true
    })
    const port = Number(new URL(daemon.origin).port)
    const lan = { localPort: port, remoteAddress: LAN_PEER }
    const lanHeaders = { Host: `${LAN_HOST}:${port}` }
    const other = { startCommand: 'other-program', workingFolder: '/tmp' }

    const writes = [
      {
        who: 'a remote-access browser with config:write and media:generate (ac-024)',
        send: () =>
          patchFrom(remoteAccessApp(daemon), '/api/v1/settings', { comfyui: other }, { Host: 'quick-tunnel.trycloudflare.com', Authorization: `Bearer ${remoteToken}` }, { localPort: INGRESS_PORT, remoteAddress: '127.0.0.1' }),
      },
      {
        who: 'a LAN browser with the owner key (ac-025)',
        send: () => patchFrom(daemon.app, '/api/v1/settings', { comfyui: other }, { ...lanHeaders, 'X-TurboLLM-Auth': ownerKey.full }, lan),
      },
      {
        who: 'a Turbo Link token with config:write (ac-026)',
        send: () =>
          patchFrom(daemon.app, '/api/link/v1/config', { patch: { 'comfyui.startCommand': other.startCommand, 'comfyui.workingFolder': other.workingFolder } }, { ...lanHeaders, 'X-TurboLLM-Auth': linkKey.full }, lan),
      },
    ]
    for (const write of writes) {
      const answer = await write.send()
      assert.ok(answer.status >= 400 && answer.status < 500, `${write.who}: refused, got ${answer.status} ${answer.text}`)
      assert.deepEqual(await storedStartFields(daemon), saved, `${write.who}: the saved values are unchanged`)
    }

    await patchFrom(daemon.app, '/api/v1/settings', { comfyui: { ...other, reverseGate: true } }, { ...lanHeaders, 'X-TurboLLM-Auth': ownerKey.full }, lan)
    assert.deepEqual(await storedStartFields(daemon), saved, 'a LAN write carrying another setting beside the two fields changes neither field')

    const local = await daemon.client.patchSettings({ comfyui: { startCommand: 'comfy-launcher' } })
    assert.equal(local.status, 200, `control: the local browser's write is accepted (ac-023), got ${local.status}`)
    assert.equal((await storedStartFields(daemon)).startCommand, 'comfy-launcher', 'control: the local write is stored')
  } finally {
    await daemon.stop()
  }
})
