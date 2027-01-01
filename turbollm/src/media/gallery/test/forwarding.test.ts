// The gallery on a forwarding device and its media host, on a link pair (checks.md, Harness: link pair): H is the
// media host, F an Android-platform daemon with the forwarding backend, linked through a proxy the test cuts and
// restores. flow:mggl-forwarded-origin-label, flow:mggl-phone-gallery-offline, flow:mggl-phone-delete-offline,
// flow:mggl-phone-import-forwarded, flow:mggl-phone-import-refusals, flow:mggl-phone-export-offline and
// contract:mggl-permission-denied (link half), MGGL-C-108 and MGGL-C-110; and the forwarded-registration suspected bugs
// the owner decided to fix: SB-15 (request key dropped), SB-16 (device clock as created time) and SB-18 (a refused read
// reported as not found). MGGL-C-050.7 is the parent's storage summary on the device (MGEN-C-058.4, already covered by
// forward-media.test.ts) and gets no test here.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { LINK_PRESETS } from '../../../link/capabilities'
import type { MediaClock } from '../../test/test-support/media-daemon'
import { bootLinkPair, chatWithMessages, HOST_KEY_ID, HOST_MACHINE, type LinkPair, type LinkPairOptions } from '../../test/test-support/forward-pair'
import { copiesOf, filesUnder, isBookkeeping, newFiles } from '../../test/test-support/forward-storage'
import { until } from '../../test/test-support/forward-wait'
import { assertPermissionDenied } from '../../test/test-support/store-credentials'
import { paddedMp4 } from '../../test/test-support/store-fixture'
import { specStrings } from '../../test/test-support/vectors'
import { GalleryClient } from './test-support/gallery-client'
import { inspectExport, readArchive } from './test-support/export-archive'
import { archiveOf, chatFileFor, type Described, galleryFixture, seededPng } from './test-support/gallery-fixtures'
import { galleryFixtureBytes } from './test-support/gallery-vectors'
import { registration, smallImage } from './test-support/gallery-world'
import { conversationIds, importedChatId, importTempFiles, notIncludedParts } from './test-support/import-harness'
import { probePicture } from './test-support/thumbnail-probe'

const REGISTER = '/api/link/v1/media'
const ZIP = 'application/zip'
const DEVICE = 'Pixel 8'
const DAY_MS = 86_400_000
const LARGE_IMAGE = { bytes: galleryFixtureBytes('image-2048x1024.png'), filename: 'image-2048x1024.png', declaredType: 'image/png' }

async function pairFor(t: TestContext, opts: LinkPairOptions = {}): Promise<LinkPair & { phone: GalleryClient; hostGallery: GalleryClient }> {
  const pair = await bootLinkPair({ hostKeyName: `link:${DEVICE}`, ...opts })
  t.after(async () => {
    pair.proxy.restore()
    await pair.stop()
  })
  return Object.assign(pair, { phone: GalleryClient.owner(pair.forwarder.origin), hostGallery: GalleryClient.owner(pair.host.origin) })
}

/** Registers `file` on F under a new chat message of F. */
async function registerOnPhone(pair: LinkPair, file = smallImage(), details: Parameters<typeof registration>[1] = {}): Promise<string> {
  const chat = chatWithMessages(pair.forwarder, ['import'])
  const answer = await pair.forwarder.client.register(file, registration({ kind: 'chat', conversation: chat.conversation, message: chat.messages[0] }, details))
  assert.ok(answer.status < 300 && typeof answer.body.id === 'string', `F's registration answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`)
  return answer.body.id
}

/** H's items as F's link token lists them. */
async function hostItems(pair: LinkPair): Promise<string[]> {
  const listing = await pair.hostAsLink.list()
  assert.equal(listing.status, 200, `H's listing for the link answered ${listing.status}`)
  return listing.body.items.map((item) => item.id)
}

function assertHostUnreachable(answer: { status: number; failure: { category: string; machine?: string; reason?: string } | null }, what: string): void {
  assert.deepEqual({ category: answer.failure?.category, machine: answer.failure?.machine }, { category: 'host_unreachable', machine: HOST_MACHINE }, `${what} answered ${answer.status} ${JSON.stringify(answer.failure)}`)
}

function fiveItemArchive(): { archive: Buffer; described: Described[] } {
  const described: Described[] = [1, 2, 3, 4, 5].map((n) => ({ name: `media/${n}.png`, bytes: seededPng(500 + n) }))
  return { archive: archiveOf(chatFileFor(described), described.map((d) => ({ name: d.name, data: d.bytes, method: 0 }))), described }
}

test('MGGL-C-001.4 the media host labels an item registered on a forwarding device with the forwarded label and the device’s current name', async (t) => {
  const pair = await pairFor(t)
  await registerOnPhone(pair)
  const [onHost] = await hostItems(pair)
  const listed = await pair.hostGallery.listedItem(onHost ?? '')
  assert.deepEqual(listed.origin_label, { origin_key: 'mggl.origin.forwarded', origin_params: { device: DEVICE } })
})

test('MGGL-C-050.1 a forwarding device’s gallery lists its own chats’ items and none of the media host’s own', async (t) => {
  const pair = await pairFor(t)
  const hostOwn = await pair.host.client.register(smallImage(2000), registration({ kind: 'api', request: 'host-own' }))
  assert.ok(hostOwn.status < 300)
  const phoneItem = await registerOnPhone(pair)
  assert.deepEqual(await pair.phone.listedIds(), [phoneItem])
})

test('MGGL-C-050.2 MGGL-C-050.5 with the media host offline a thumbnail on the device answers host_unreachable naming the machine, and is served again once it returns', async (t) => {
  const pair = await pairFor(t)
  const item = await registerOnPhone(pair, LARGE_IMAGE)
  pair.proxy.cut()
  const offline = await pair.phone.thumbnail(item)
  const failure = (JSON.parse(offline.bytes.toString('utf8') || '{}') as { error?: { category: string; machine?: string } }).error
  assert.deepEqual({ status: offline.status, category: failure?.category, machine: failure?.machine }, { status: 503, category: 'host_unreachable', machine: HOST_MACHINE })
  pair.proxy.restore()
  const back = await pair.phone.thumbnail(item)
  assert.equal(back.status, 200, `after the host returns the thumbnail answered ${back.status}`)
  assert.equal(probePicture(back.bytes).width, 512)
})

test('MGGL-C-050.3 with the media host offline the device’s listing still filters and its item route answers the kept record', async (t) => {
  const pair = await pairFor(t)
  const image = await registerOnPhone(pair, smallImage(), { mode: 'text_to_image', prompt: 'offline fox', createdAt: Date.UTC(2026, 11, 1, 9) })
  const video = await registerOnPhone(pair, paddedMp4(4096))
  pair.proxy.cut()
  assert.deepEqual(await pair.phone.listedIds({ type: 'video' }), [video])
  const read = await pair.phone.item(image)
  assert.equal(read.status, 200, `the item route answered ${read.status}`)
  assert.deepEqual({ prompt: read.body.prompt, mode: read.body.mode, created_at: read.body.created_at }, { prompt: 'offline fox', mode: 'text_to_image', created_at: Date.UTC(2026, 11, 1, 9) })
})

test('MGGL-C-050.4 with the media host offline a download address on the device is refused host_unreachable naming the machine', async (t) => {
  const pair = await pairFor(t)
  const item = await registerOnPhone(pair)
  pair.proxy.cut()
  const answer = await pair.phone.address(item, { purpose: 'download', tz: 'UTC' })
  assertHostUnreachable(answer, 'the download address')
  assert.equal(answer.body.url, undefined, 'and no address')
})

test('MGGL-C-050.6 after a thumbnail and a download through the device, its storage holds no copy of the file or the thumbnail', async (t) => {
  const pair = await pairFor(t)
  const item = await registerOnPhone(pair, LARGE_IMAGE)
  const thumb = await pair.phone.thumbnail(item)
  assert.equal(thumb.status, 200, `the thumbnail answered ${thumb.status}`)
  const address = await pair.phone.address(item, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the download address answered ${address.status}`)
  const file = await pair.phone.transfer(address.body.url)
  assert.ok(file.bytes.equals(LARGE_IMAGE.bytes), 'the download is the stored file')
  assert.deepEqual(copiesOf(pair.forwarder.dataDir, LARGE_IMAGE.bytes), [], 'no copy of the file on F')
  assert.deepEqual(copiesOf(pair.forwarder.dataDir, thumb.bytes), [], 'no copy of the thumbnail on F')
})

test('MGGL-C-051.1 MGGL-C-051.2 deleting on the device with the host offline hides the item at once, and the host deletes it once the link returns', async (t) => {
  const pair = await pairFor(t)
  const item = await registerOnPhone(pair)
  const [onHost] = await hostItems(pair)
  pair.proxy.cut()
  const deleted = await pair.forwarder.client.deleteMedia(item)
  assert.ok(deleted.status < 300, `the delete on F answered ${deleted.status}`)
  assert.deepEqual(await pair.phone.listedIds(), [], 'gone from F’s gallery at once')
  assert.equal((await pair.phone.item(item)).body.deleted, true, 'the item route answers deleted')
  pair.proxy.restore()
  await until(async () => ((await hostItems(pair)).includes(onHost ?? '') ? undefined : true), 'the item to leave H')
})

test('MGGL-C-052.1 MGGL-C-052.2 MGGL-C-052.3 importing a three-item export on the device stores the items on the host as forwarded, byte-identical, with no copy on the device', async (t) => {
  const pair = await pairFor(t)
  const archive = galleryFixture('export-three.turbollm-chat.zip')
  const entries = readArchive(archive).filter((e) => e.name.startsWith('media/'))
  const answer = await pair.phone.importFile(archive, { contentType: ZIP })
  const chat = importedChatId(answer, 'the import on F')
  assert.equal(answer.body.skipped, 0)

  const onPhone = await pair.phone.listedIds({ chat })
  assert.equal(onPhone.length, 3, 'F’s gallery lists three items under the imported chat')
  const phoneHashes = await Promise.all(onPhone.map(async (id) => (await pair.forwarder.client.mediaFile(id)).bytes.toString('base64')))
  assert.deepEqual(phoneHashes.sort(), entries.map((e) => e.data.toString('base64')).sort(), 'byte-identical to the archive’s files')
  const onHost = await hostItems(pair)
  assert.equal(onHost.length, 3, 'H holds three items for the link')
  for (const id of onHost) {
    const record = await pair.host.client.mediaRead(id)
    assert.equal(record.body.origin.kind, 'forwarded')
    assert.ok(JSON.stringify(record.body.origin).includes(HOST_KEY_ID), 'naming F’s link')
    assert.deepEqual((await pair.hostGallery.listedItem(id)).origin_label, { origin_key: 'mggl.origin.forwarded', origin_params: { device: DEVICE } })
  }
  for (const entry of entries) assert.deepEqual(copiesOf(pair.forwarder.dataDir, entry.data), [], `no copy of ${entry.name} on F`)
  assert.deepEqual(importTempFiles(pair.forwarder), [], 'no leftover import file on F')
})

test('MGGL-C-052.4 an item upload retried after a dropped answer leaves one item on the host, with the same request key', async (t) => {
  const pair = await pairFor(t)
  pair.proxy.dropNextAnswer({ method: 'POST', path: REGISTER })
  const answer = await pair.phone.importFile(galleryFixture('export-three.turbollm-chat.zip'), { contentType: ZIP })
  importedChatId(answer, 'the import on F')
  assert.equal((await hostItems(pair)).length, 3, 'three items on H, not four')
  const uploads = pair.proxy.requestsTo(REGISTER, 'POST')
  const dropped = uploads.find((u) => u.dropped)
  assert.ok(dropped?.requestKey, 'the dropped upload carried a request key')
  assert.equal(uploads.filter((u) => u.requestKey === dropped.requestKey).length, 2, 'its retry carried the same key')
})

test('MGGL-C-052.5 deleting the imported chat on the device deletes on the host its items no other chat there references', async (t) => {
  const pair = await pairFor(t)
  const chat = importedChatId(await pair.phone.importFile(galleryFixture('export-three.turbollm-chat.zip'), { contentType: ZIP }), 'the import on F')
  const items = await pair.phone.listingPages({ chat }).then((pages) => pages.flat())
  const kept = items[items.length - 1]
  assert.ok(kept?.chat, 'the oldest item names its message')
  const fork = await fetch(`${pair.forwarder.origin}/api/v1/conversations/${chat}/fork`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messageId: kept.chat.message_id }) })
  assert.ok(fork.status < 300, `the fork on F answered ${fork.status}`)
  const deleted = await fetch(`${pair.forwarder.origin}/api/v1/conversations/${chat}`, { method: 'DELETE' })
  assert.equal(deleted.status, 200)
  await until(async () => ((await hostItems(pair)).length === 1 ? true : undefined), 'H to keep only the forked item')
})

test('MGGL-C-053.1 MGGL-C-053.7 with the host offline an import on the device is refused forward_unreachable naming the machine and creates nothing anywhere', async (t) => {
  const pair = await pairFor(t)
  const chats = conversationIds(pair.forwarder)
  const phoneFiles = filesUnder(pair.forwarder.dataDir)
  pair.proxy.cut()
  const answer = await pair.phone.importFile(galleryFixture('export-three.turbollm-chat.zip'), { contentType: ZIP })
  assert.deepEqual({ status: answer.status, category: answer.failure?.category, machine: answer.failure?.machine ?? answer.body.machine }, { status: 409, category: 'forward_unreachable', machine: HOST_MACHINE })
  assert.deepEqual(conversationIds(pair.forwarder), chats, 'no chat on F')
  assert.deepEqual(importTempFiles(pair.forwarder), [], 'no import file left on F')
  // F's boot model scan may write its models-cache.json at any time; only media and import files count here.
  assert.deepEqual(newFiles(pair.forwarder.dataDir, phoneFiles).filter((path) => !isBookkeeping(path)), [], 'no new media or import file on F')
  pair.proxy.restore()
  assert.deepEqual(await hostItems(pair), [], 'nothing on H')
})

test('MGGL-C-053.2 with no link chosen an import on the device is refused forward_not_configured', async (t) => {
  const pair = await pairFor(t, { linkChosen: false })
  const chats = conversationIds(pair.forwarder)
  const answer = await pair.phone.importFile(galleryFixture('export-three.turbollm-chat.zip'), { contentType: ZIP })
  assert.deepEqual({ status: answer.status, category: answer.failure?.category }, { status: 409, category: 'forward_not_configured' })
  assert.deepEqual(conversationIds(pair.forwarder), chats)
})

test('MGGL-C-053.3 with a link token lacking media:generate an import on the device is refused forward_forbidden naming the machine, creating nothing on either side', async (t) => {
  const pair = await pairFor(t, { grant: grantWithoutMedia() })
  const chats = conversationIds(pair.forwarder)
  const answer = await pair.phone.importFile(galleryFixture('export-three.turbollm-chat.zip'), { contentType: ZIP })
  assert.deepEqual({ status: answer.status, category: answer.failure?.category, machine: answer.failure?.machine ?? answer.body.machine }, { status: 409, category: 'forward_forbidden', machine: HOST_MACHINE })
  assert.deepEqual(conversationIds(pair.forwarder), chats)
  const hostListing = await pair.host.client.list()
  assert.deepEqual(hostListing.body.items, [], 'nothing on H')
})

test('MGGL-C-053.4 cutting the link after two of five uploads refuses the import, leaves no chat on the device, and the host holds none of the five once it returns', async (t) => {
  const pair = await pairFor(t)
  const { archive } = fiveItemArchive()
  const chats = conversationIds(pair.forwarder)
  const importing = pair.phone.importFile(archive, { contentType: ZIP })
  const answeredEarly = importing.then((early) => {
    throw new Error(`the import answered ${early.status} ${JSON.stringify(early.body).slice(0, 200)} before two uploads reached H`)
  })
  await Promise.race([pair.proxy.waitForRequests((r) => r.method === 'POST' && r.path === REGISTER, 2, 'two uploads to reach H', 60_000), answeredEarly])
  answeredEarly.catch(() => undefined)
  pair.proxy.cut()
  const answer = await importing
  assert.deepEqual({ status: answer.status, category: answer.failure?.category }, { status: 409, category: 'forward_unreachable' })
  assert.deepEqual(conversationIds(pair.forwarder), chats, 'no chat on F')
  pair.proxy.restore()
  await until(async () => ((await hostItems(pair)).length === 0 ? true : undefined), 'H to hold none of the five')
})

test('MGGL-C-053.5 importing without media with the host offline creates the chat with one not-included placeholder per entry and no media item anywhere', async (t) => {
  const pair = await pairFor(t)
  pair.proxy.cut()
  const answer = await pair.phone.importFile(galleryFixture('export-three.turbollm-chat.zip'), { contentType: ZIP, withoutMedia: true })
  const chat = importedChatId(answer, 'the import without media')
  assert.deepEqual(notIncludedParts(pair.forwarder, chat).map((p) => p.prompt), ['fixture prompt 1', 'fixture prompt 2', 'fixture prompt 3'])
  assert.deepEqual(await pair.phone.listedIds(), [], 'no media item on F')
  pair.proxy.restore()
  assert.deepEqual(await hostItems(pair), [], 'no media item on H')
})

test('MGGL-C-053.6 retrying the import once the host is reachable imports the chat with all its media', async (t) => {
  const pair = await pairFor(t)
  const archive = galleryFixture('export-three.turbollm-chat.zip')
  pair.proxy.cut()
  assert.equal((await pair.phone.importFile(archive, { contentType: ZIP })).status, 409, 'refused while the host is offline')
  pair.proxy.restore()
  const chat = importedChatId(await pair.phone.importFile(archive, { contentType: ZIP }), 'the retried import')
  assert.equal((await pair.phone.listedIds({ chat })).length, 3)
  assert.equal((await hostItems(pair)).length, 3)
})

test('MGGL-C-035.1 MGGL-C-035.2 with the host offline a with-media export on the device is refused naming the machine, and the text-only export still works', async (t) => {
  const pair = await pairFor(t)
  const chat = chatWithMessages(pair.forwarder, ['make two'])
  for (const n of [1, 2]) {
    const registered = await pair.forwarder.client.register({ bytes: seededPng(n), filename: `${n}.png`, declaredType: 'image/png' }, registration({ kind: 'chat', conversation: chat.conversation, message: chat.messages[0] }, { prompt: `item ${n}` }))
    assert.ok(registered.status < 300)
  }
  pair.proxy.cut()
  const plan = await pair.phone.exportPlan(chat.conversation)
  assert.deepEqual({ status: plan.status, decision: plan.body.decision, machine: plan.body.machine }, { status: 200, decision: 'host_unreachable', machine: HOST_MACHINE })
  const refused = await pair.phone.exportAddress(chat.conversation, { include_media: true, tz: 'UTC' })
  assertHostUnreachable(refused, 'the with-media export address')
  assert.equal(refused.body.url, undefined)
  const text = await pair.phone.exportAddress(chat.conversation, { include_media: false, tz: 'UTC' })
  assert.equal(text.status, 200, `the text-only export address answered ${text.status}`)
  const exported = inspectExport((await pair.phone.transfer(text.body.url)).bytes)
  assert.equal(exported.form, 'text')
  assert.deepEqual(exported.chat.messages.flatMap((m) => m.media ?? []).map((d) => d.prompt).sort(), ['item 1', 'item 2'])
})

test('MGGL-C-010.1 a Turbo Link token without media:generate is refused thumbnails and addresses on the host’s façade', async (t) => {
  const pair = await pairFor(t, { grant: grantWithoutMedia() })
  const own = await pair.host.client.register(smallImage(), registration({ kind: 'api', request: 'host-own' }))
  const facade = GalleryClient.linkFacade(pair.host.origin, pair.token)
  const thumb = await facade.thumbnail(own.body.id)
  assertPermissionDenied({ status: thumb.status, body: JSON.parse(thumb.bytes.toString('utf8') || '{}') }, 'media:generate', 'the façade thumbnail')
  assertPermissionDenied(await facade.address(own.body.id, { purpose: 'download', tz: 'UTC' }), 'media:generate', 'the façade address')
})

test('SB-15 two registrations on the device with the same request key answer the same item and the host holds one', async (t) => {
  const pair = await pairFor(t)
  const chat = chatWithMessages(pair.forwarder, ['import'])
  const origin = { kind: 'chat', conversation: chat.conversation, message: chat.messages[0] }
  const first = await pair.forwarder.client.register(smallImage(), registration(origin, { requestKey: 'k1' }))
  const second = await pair.forwarder.client.register(smallImage(), registration(origin, { requestKey: 'k1' }))
  assert.ok(first.status < 300 && second.status < 300)
  assert.equal(second.body.id, first.body.id, 'the retried registration answers the item already made')
  assert.equal((await hostItems(pair)).length, 1, 'H holds one item')
})

test('SB-16 a forwarded item’s created time on the device is the media host’s, not the device’s own clock', async (t) => {
  const behind: MediaClock = {
    now: () => Date.now() - 10 * DAY_MS,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  }
  const pair = await pairFor(t, { forwarderClock: behind })
  const item = await registerOnPhone(pair)
  const [onHost] = await hostItems(pair)
  const hostRecord = await pair.hostAsLink.mediaRead(onHost ?? '')
  const phoneRecord = await pair.forwarder.client.mediaRead(item)
  assert.equal(phoneRecord.body.created_at, hostRecord.body.created_at)
})

test('SB-18 a forwarded item whose host refuses the read is reported forward_forbidden, not not_found', async (t) => {
  const pair = await pairFor(t)
  const item = await registerOnPhone(pair)
  pair.host.deps.store.update((c) => {
    const key = c.apiKeys.find((k) => k.id === HOST_KEY_ID)
    if (key?.grant && 'capabilities' in key.grant) key.grant.capabilities = key.grant.capabilities.filter((cap) => cap !== 'media:generate')
  })
  const read = await pair.forwarder.client.mediaRead(item)
  assert.notEqual(read.status, 404, `the read answered ${read.status} ${JSON.stringify(read.body)}`)
  assert.equal(read.failure?.category, 'forward_forbidden')
  assert.equal(read.failure?.reason, specStrings()['mgen.error.forward_forbidden']?.replace('{machine}', HOST_MACHINE) ?? read.failure?.reason)
})

/** A link grant without `media:generate` that boot keeps as it is: the full preset without it is the preset from
 *  before media generation, which the host's one-time migration upgrades (MGEN-C-070.6). */
function grantWithoutMedia(): string[] {
  const grant = [...LINK_PRESETS.server]
  assert.ok(!grant.includes('media:generate'), 'the token lacks media:generate')
  return grant
}
