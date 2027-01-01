// contract:mgap-held-text, the linked-machine case (checks.md): during a swap, a chat completion naming
// `<machine>/<model>` of an online linked machine touches no local model, is forwarded at once and is answered from
// there, not held (MGAP-C-080.11; vectors mgap_held_wire hw-014, hw-028). Host H is a recording stand-in of the Turbo
// Link façade on loopback (hello, models, chat completions), linked in this daemon's config before boot, so the real
// catalog refresh and the real link proxy run.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=120000 src/media/api/test/held-linked.test.ts
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { LINK_API_VERSIONS } from '../../../link/protocol'
import { enableTurboLink } from '../../test/test-support/store-access'
import { chatBody, HeldRig, SWAP_MODES } from './test-support/held-rig'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const HOST_NAME = 'H'
const HOST_MODEL = 'Y'
const HOST_REPLY = 'reply from H'
const FORWARDED_WITHIN_MS = 1_000

/** Host H's façade: answers hello, its model list (Y, loaded) and chat completions, recording when each chat arrived. */
class LinkedHost {
  readonly chats: number[] = []
  private server: Server | null = null

  async start(): Promise<string> {
    const server = createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        if (req.url === '/api/link/v1/hello') {
          res.end(JSON.stringify({ machineId: 'machine-h', machineName: HOST_NAME, appVersion: 'test', linkApiVersions: LINK_API_VERSIONS, capabilities: ['models:use'] }))
        } else if (req.url === '/api/link/v1/models') {
          res.end(JSON.stringify({ machineName: HOST_NAME, models: [{ key: HOST_MODEL, name: HOST_MODEL, loaded: true }] }))
        } else if (req.url === '/api/link/v1/chat/completions') {
          this.chats.push(performance.now())
          res.end(JSON.stringify({ id: 'h1', object: 'chat.completion', created: 1, model: HOST_MODEL, choices: [{ index: 0, message: { role: 'assistant', content: HOST_REPLY }, finish_reason: 'stop' }] }))
        } else {
          res.statusCode = 404
          res.end('{}')
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    this.server = server
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

for (const mode of SWAP_MODES) {
  test(`MGAP-C-080.11 during a ${mode} swap, a chat completion naming <machine>/<model> of an online linked machine is forwarded at once and answered from there, not held`, { skip: SKIP_WINDOWS }, async (t) => {
    const host = new LinkedHost()
    const baseUrl = await host.start()
    t.after(() => host.stop())
    const rig = await HeldRig.boot(t, {
      criterion: 'MGAP-C-080.11',
      gate: mode === 'gate',
      configure: (c) => {
        enableTurboLink(c)
        c.links = [
          { id: 'link-h', name: HOST_NAME, baseUrl, token: 'tllm-link-token-of-h', machineId: 'machine-h', grantedCapabilities: ['models:use'], linkApiVersion: 1, status: 'online', lastSeenAt: null, lastError: null },
        ] as typeof c.links
      },
    })
    await rig.daemon.deps.links?.probeAll()
    await rig.loadModel(rig.models.M)
    const swap = await rig.swap(mode)
    const linked = rig.v1('/v1/chat/completions', chatBody(`${HOST_NAME}/${HOST_MODEL}`, 'linked'))
    await linked.done
    const startsBefore = rig.starts().length

    assert.equal(linked.status, 200, `MGAP-C-080.11 (${mode}): ${linked.describe()}`)
    assert.equal(host.chats.length, 1, `MGAP-C-080.11 (${mode}): H received the request once`)
    assert.ok(host.chats[0] - linked.startedAt <= FORWARDED_WITHIN_MS, `MGAP-C-080.11 (${mode}): reached H after ${Math.round(host.chats[0] - linked.startedAt)} ms`)
    const reply = linked.json() as { choices?: { message?: { content?: string } }[] }
    assert.equal(reply.choices?.[0]?.message?.content, HOST_REPLY, `MGAP-C-080.11 (${mode}): answered from H`)
    assert.equal(rig.engine.requestsMarked('linked').length, 0, `MGAP-C-080.11 (${mode}): no local engine received it`)
    assert.equal(rig.daemon.deps.manager.status().state, 'stopped', `MGAP-C-080.11 (${mode}): M is still swapped out when H's answer arrives`)
    await swap.end()
    await rig.waitLoaded(rig.models.M)
    assert.deepEqual(rig.starts().slice(startsBefore).map((s) => s.model), [rig.models.M.name], `MGAP-C-080.11 (${mode}): only M's reload ran`)
  })
}
