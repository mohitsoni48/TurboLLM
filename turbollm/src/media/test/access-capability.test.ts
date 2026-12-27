// contract:mgen-capability-routes (checks.md): scoped credentials need `media:generate` for every job, media, summary
// and notice route, refused with `permission_denied` naming it and nothing changed; Settings > Media generation keeps
// the config write capability. Vectors: mgen_access ac-002 to ac-007, ac-009, ac-010, ac-021, ac-022.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ContractClient } from './test-support/contract-client'
import { textToImage } from './test-support/media-daemon'
import { enableTurboLink, IngressCaller, mintLinkToken, parseBody } from './test-support/store-access'
import { assertPermissionDenied } from './test-support/store-credentials'
import { fixtureFile } from './test-support/store-fixture'
import { bootStoreWorld, type StoreWorld } from './test-support/store-world'
import { loadVectors } from './test-support/vectors'

interface AccessCase {
  credential: { kind: string; grant: string[] | null }
  action: string
}

const ACCESS = loadVectors<AccessCase, { result: string; capability: string | null }>('mgen_access')
const grantOf = (id: string): string[] => {
  const found = ACCESS.cases.find((c) => c.id === id)
  assert.ok(found?.input.credential.grant, `vector ${id} has a grant`)
  return found.input.credential.grant
}

function remote(w: StoreWorld, vectorId: string, t: { after: (fn: () => void) => void }): IngressCaller {
  const caller = IngressCaller.open(w.daemon, grantOf(vectorId))
  t.after(() => caller.close())
  return caller
}

test('MGEN-C-070.1 a remote credential without media:generate is refused a submission, and no job is created', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-070.1')
  const before = await w.daemon.client.queue()
  assert.equal(before.status, 200, `the owner's queue snapshot answered ${before.status}`)
  const caller = remote(w, 'ac-002', t)
  assertPermissionDenied(await caller.call('POST', '/api/v1/media-generation/jobs', textToImage('refused fox')), 'media:generate', 'ac-002 the submission')
  assert.deepEqual((await w.daemon.client.queue()).body, before.body, 'no job was created')
  assert.deepEqual(w.backend.accepted, [], 'the backend received nothing')
  const subscriber = remote(w, 'ac-005', t)
  const events = await subscriber.response('GET', '/api/v1/events', { headers: { accept: 'text/event-stream' } })
  const body = events.status === 200 ? {} : parseBody(await events.text())
  if (events.status === 200) await events.body?.cancel()
  assertPermissionDenied({ status: events.status, body }, 'media:generate', 'ac-005 the event channel subscription')
})

test('MGEN-C-070.2 a remote credential without media:generate is refused a media read and a media list', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-070.2')
  const item = await w.fixture.registerUnder(w.fixture.answer(await w.fixture.chat('owner chat')), fixtureFile('input-4x4.png'))
  const caller = remote(w, 'ac-003', t)
  assertPermissionDenied(await caller.call('GET', `/api/v1/media/${item.id}`), 'media:generate', 'ac-003 the media read')
  assertPermissionDenied(await caller.call('GET', '/api/v1/media'), 'media:generate', 'ac-004 the media list')
  assertPermissionDenied(await caller.call('POST', '/api/v1/media', { details: { origin: { kind: 'api', request: 'r' } } }), 'media:generate', 'ac-021 the media registration')
  // A chat item: a remote credential reaches it when it also reads chats.
  const allowed = IngressCaller.open(w.daemon, ['media:generate', 'models:use'])
  t.after(() => allowed.close())
  const read = await allowed.call('GET', `/api/v1/media/${item.id}`)
  assert.equal(read.status, 200, 'control: a remote credential with media:generate and models:use reads a chat item')
})

test('MGEN-C-070.3 a credential without config write is refused a change of the selected backend, and the setting is unchanged', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-070.3')
  const backendSetting = async () => ((await w.daemon.client.settings()).body as { mediaGeneration?: { backend?: string } }).mediaGeneration?.backend
  assert.equal(await backendSetting(), 'test', 'Settings > Media generation reads the selected backend')
  const caller = remote(w, 'ac-007', t)
  const refused = await caller.call('PATCH', '/api/v1/settings', { mediaGeneration: { backend: 'comfyui' } })
  assert.equal(refused.status, 403, 'ac-007: a remote credential with media:generate but without config:write is refused')
  assert.equal(await backendSetting(), 'test', 'the selected backend is unchanged')
  const owner = await w.daemon.client.patchSettings({ mediaGeneration: { backend: 'comfyui' } })
  assert.equal(owner.status, 200, 'control: the owner key changes it')
  assert.equal(await backendSetting(), 'comfyui')
})

test('MGEN-C-070.4 a Turbo Link token with media:generate can submit, and one without it cannot', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-070.4', { configure: enableTurboLink })
  const withCapability = await mintLinkToken(w.daemon.origin, 'with', grantOf('ac-009'))
  const without = await mintLinkToken(w.daemon.origin, 'without', grantOf('ac-010'))
  const allowed = await ContractClient.linkFacade(w.daemon.origin, withCapability.token).submit(textToImage('linked fox'))
  assert.ok(allowed.status >= 200 && allowed.status < 300, `ac-009: the token with media:generate submits (answered ${allowed.status})`)
  const refusedClient = ContractClient.linkFacade(w.daemon.origin, without.token)
  assertPermissionDenied(await refusedClient.submit(textToImage('refused fox')), 'media:generate', 'ac-010 the link submission')
  assertPermissionDenied(await refusedClient.summary(), 'media:generate', 'ac-022 the link summary')
  await w.backend.waitForAccepted(1)
  assert.deepEqual(w.backend.accepted.map((a) => a.job.id), [allowed.body.id], 'only the permitted token’s job was created')
})
