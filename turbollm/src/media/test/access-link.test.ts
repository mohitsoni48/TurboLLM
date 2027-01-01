// Turbo Link tokens and media (checks.md): inspect:mgen-link-presets, flow:mgen-link-token-migration,
// contract:mgen-link-visibility, contract:mgen-notice-visibility and the link half of contract:mgen-storage-summary.
// A link token reaches the media host through the façade (/api/link/v1) and sees only the jobs and media it
// submitted or registered. Vectors: mgen_access ac-011 to ac-019, mgen_storage_summary ss-003,
// mgen_grant_migration gm-001 to gm-009.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { LINK_PRESETS } from '../../link/capabilities'
import { tmpDir } from '../../test-support/tmp'
import { ContractClient, type StorageSummary } from './test-support/contract-client'
import { EventLog } from './test-support/event-log'
import { textToImage } from './test-support/media-daemon'
import { bootFromConfigDir, enableTurboLink, IngressCaller, inboundGrants, mintLinkToken, writeConfigBeforeBoot } from './test-support/store-access'
import { assertPermissionDenied, PREVIOUS_FULL, storedKey } from './test-support/store-credentials'
import { fixtureFile, paddedMp4, paddedPng, storedRecord } from './test-support/store-fixture'
import { bootStoreWorld, type StoreWorld } from './test-support/store-world'
import { TestBackend } from './test-support/test-backend'
import { loadVectors } from './test-support/vectors'

const MEDIA = ['media:generate']

async function linkWorld(t: Parameters<typeof bootStoreWorld>[0], criterion: string): Promise<{ w: StoreWorld; l1: ContractClient; l1Token: string }> {
  const w = await bootStoreWorld(t, criterion, { configure: enableTurboLink })
  const { token } = await mintLinkToken(w.daemon.origin, 'L1', MEDIA)
  return { w, l1: ContractClient.linkFacade(w.daemon.origin, token), l1Token: token }
}

test('MGEN-C-070.5 the Turbo Link full preset grants media:generate, and the inference and server presets do not', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-070.5', { configure: enableTurboLink })
  for (const preset of ['full', 'inference', 'server'] as const) await mintLinkToken(w.daemon.origin, preset, LINK_PRESETS[preset], preset)
  const grants = Object.fromEntries((await inboundGrants(w.daemon.origin)).map((g) => [g.name, g.capabilities.includes('media:generate')]))
  assert.deepEqual(grants, { full: true, inference: false, server: false })
})

test('MGEN-C-070.6 after upgrading, a link token minted earlier with the full preset carries media:generate and submits; inference, server and customised grants do not gain it', async (t) => {
  const dataDir = tmpDir('mgen-previous-')
  const modelDir = join(dataDir, 'models')
  mkdirSync(modelDir)
  const keys = {
    full: storedKey('link:full', { capabilities: PREVIOUS_FULL }),
    inference: storedKey('link:inference', { capabilities: ['models:use'] }),
    server: storedKey('link:server', { capabilities: ['models:use', 'models:wake', 'models:load', 'models:unload'] }),
    custom: storedKey('link:custom', { capabilities: PREVIOUS_FULL.filter((c) => c !== 'config:write') }),
    remote: storedKey('remote-previous', { kind: 'remote', capabilities: PREVIOUS_FULL }),
    owner: storedKey('owner'),
  }
  writeConfigBeforeBoot(dataDir, {
    defaultEngineSeeded: true,
    modelDirs: [modelDir],
    daemon: { openBrowserOnStart: false, experimental: { turboLink: true } },
    mediaGeneration: { backend: 'test', sharesGpu: null, linkId: null },
    apiKeys: Object.values(keys).map((k) => k.key),
  })
  const media = { backends: { test: new TestBackend() }, platform: 'desktop' as const }
  const first = await bootFromConfigDir(dataDir, media)
  const grantsAfterFirstBoot = (await inboundGrants(first.origin)).map(({ id, name, capabilities }) => ({ id, name, capabilities }))
  const byName = Object.fromEntries(grantsAfterFirstBoot.map((g) => [g.name, g.capabilities]))
  try {
    assert.ok(byName.full?.includes('media:generate'), 'the full-preset token gained media:generate')
    assert.deepEqual([byName.inference, byName.server, byName.custom], [keys.inference.key.grant?.capabilities, keys.server.key.grant?.capabilities, keys.custom.key.grant?.capabilities], 'inference, server and customised grants are unchanged')
    const storedRemote = first.deps.store.snapshot().apiKeys.find((k) => k.id === keys.remote.key.id)
    assert.deepEqual(storedRemote?.grant?.capabilities, PREVIOUS_FULL, 'the remote-access credential’s grant is unchanged')
    const accepted = await ContractClient.linkFacade(first.origin, keys.full.token).submit(textToImage('upgraded fox'))
    assert.ok(accepted.status >= 200 && accepted.status < 300, `the full-preset token submits (answered ${accepted.status})`)
    for (const name of ['inference', 'server', 'custom'] as const) {
      assertPermissionDenied(await ContractClient.linkFacade(first.origin, keys[name].token).submit(textToImage(`${name} fox`)), 'media:generate', `the ${name} token's submission`)
    }
    const remote = IngressCaller.forToken(first, keys.remote.token)
    try {
      assertPermissionDenied(await remote.call('POST', '/api/v1/media-generation/jobs', textToImage('remote fox')), 'media:generate', 'the previous remote-access credential’s submission')
    } finally {
      remote.close()
    }
    const owner = await new ContractClient(first.origin, { Authorization: `Bearer ${keys.owner.token}` }).submit(textToImage('owner fox'))
    assert.ok(owner.status >= 200 && owner.status < 300, `the owner key submits (answered ${owner.status})`)
  } finally {
    await first.stop()
  }
  const second = await bootFromConfigDir(dataDir, media)
  t.after(() => second.stop())
  const grantsAfterSecondBoot = (await inboundGrants(second.origin)).map(({ id, name, capabilities }) => ({ id, name, capabilities }))
  assert.deepEqual(grantsAfterSecondBoot, grantsAfterFirstBoot, 'a second start changes no grant: the migration ran once')
})

test('MGEN-C-071.1 a Turbo Link token reading a media item made by the host’s own chat gets not found', async (t) => {
  const { w, l1 } = await linkWorld(t, 'MGEN-C-071.1')
  const hostItem = await w.fixture.registerUnder(w.fixture.answer(await w.fixture.chat('host chat')), fixtureFile('input-4x4.png'))
  const read = await l1.mediaRead(hostItem.id)
  assert.equal(read.status, 404, 'ac-011: the host chat’s item is not found for L1')
  const listing = await l1.list()
  assert.equal(listing.status, 200, `L1's listing answered ${listing.status}`)
  assert.equal(listing.body.items.some((item) => item.id === hostItem.id), false, 'L1’s listing omits it')
  assert.equal((await l1.mediaFile(hostItem.id)).status, 404, 'its file is not found for L1 either')
})

test('MGEN-C-071.2 a Turbo Link token cancelling a job from the host’s own chat gets not found, and the job continues', async (t) => {
  const { w, l1 } = await linkWorld(t, 'MGEN-C-071.2')
  const origin = { kind: 'chat', ...w.fixture.answer(await w.fixture.chat('host chat')) }
  w.backend.next({ holdBeforeStep: 0 })
  const hostJob = await w.daemon.client.submit(textToImage('host fox', { origin }))
  assert.equal(hostJob.status < 300, true, `the host job's submission answered ${hostJob.status}`)
  await w.backend.waitForAccepted(1)
  const cancel = await l1.cancel(hostJob.body.id)
  assert.equal(cancel.status, 404, 'ac-012: the cancel answers not found')
  assert.deepEqual(w.backend.interrupts, [], 'the backend received no interrupt')
  w.backend.release(hostJob.body.id)
  await w.events.waitForEnd(hostJob.body.id)
  assert.equal((await w.daemon.client.status(hostJob.body.id)).body.state, 'done', 'the host job continues to done')
})

test('MGEN-C-057.5 a Turbo Link token subscribed to the event channel receives notices only for items it submitted or registered', async (t) => {
  const { w, l1, l1Token } = await linkWorld(t, 'MGEN-C-057.5')
  const sl = EventLog.subscribe(w.daemon.origin, { Authorization: `Bearer ${l1Token}` }, '/api/link/v1/media-generation/events')
  t.after(() => sl.close())
  assert.equal(await sl.opened, 200, 'L1 subscribes through the façade')
  const hostJob = await w.fixture.generate(w.events, textToImage('host fox', { origin: { kind: 'chat', ...w.fixture.answer(await w.fixture.chat('host chat')) } }))
  const linkJob = await l1.submit(textToImage('linked fox'))
  await w.events.waitForEnd(linkJob.body.id)
  const linkJobItems = (await w.daemon.client.status(linkJob.body.id)).body.media_ids
  const linkReg = storedRecord(await l1.register(fixtureFile('input-4x4.png'), { origin: { kind: 'api', request: 'l1-reg' } }), 'L1 registering')
  await w.daemon.client.deleteMedia(hostJob.mediaIds[0])
  await l1.deleteMedia(linkReg.id)
  const barrier = storedRecord(await l1.register(fixtureFile('output-second.png'), { origin: { kind: 'api', request: 'l1-barrier' } }), 'L1 registering the barrier')
  await sl.waitFor((e) => e.event === 'media.added' && e.data.id === barrier.id, 'L1’s barrier notice')
  await w.events.waitFor((e) => e.event === 'media.added' && e.data.id === barrier.id, 'the owner’s barrier notice')

  const named = (log: EventLog, name: string) => new Set(log.named(name).map((e) => e.data.id))
  assert.deepEqual(named(sl, 'media.added'), new Set([...linkJobItems, linkReg.id, barrier.id]), 'L1 hears media.added for its job’s item and its registrations only')
  assert.deepEqual(named(sl, 'media.deleted'), new Set([linkReg.id]), 'L1 hears media.deleted for its deleted item only')
  assert.deepEqual(named(w.events, 'media.added'), new Set([...hostJob.mediaIds, ...linkJobItems, linkReg.id, barrier.id]), 'the owner hears every media.added')
  assert.deepEqual(named(w.events, 'media.deleted'), new Set([hostJob.mediaIds[0], linkReg.id]), 'the owner hears every media.deleted')
})

test('MGEN-C-058.3 a Turbo Link token’s summary counts only the items it submitted or registered', async (t) => {
  const { w, l1 } = await linkWorld(t, 'MGEN-C-058.3')
  const vector = loadVectors<{ items: { type: string; bytes: number; identity: string }[] }, StorageSummary>('mgen_storage_summary').cases.find((c) => c.id === 'ss-003')
  assert.ok(vector, 'vector ss-003')
  const { token: l2Token } = await mintLinkToken(w.daemon.origin, 'L2', MEDIA)
  const clients: Record<string, ContractClient> = { L1: l1, L2: ContractClient.linkFacade(w.daemon.origin, l2Token), owner: w.daemon.client }
  for (const [index, item] of vector.input.items.entries()) {
    const file = item.type === 'image' ? paddedPng(item.bytes, `image-${index}.png`) : paddedMp4(item.bytes, `video-${index}.mp4`)
    storedRecord(await clients[item.identity].register(file, { origin: { kind: 'api', request: `${item.identity}-${index}` } }), `${item.identity} registering item ${index}`)
  }
  const link = await l1.summary()
  assert.equal(link.status, 200, `L1's summary answered ${link.status}`)
  const { total, image, video } = link.body
  assert.deepEqual({ total, image, video }, vector.expect, 'L1’s summary equals ss-003')
  assert.equal((await w.daemon.client.summary()).body.total?.count, vector.input.items.length, 'the owner’s summary counts every item')
})
