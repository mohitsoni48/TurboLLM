// inspect:mgen-forward-media-references, flow:mgen-forward-register, flow:mgen-forward-notices and
// flow:mgen-forward-storage-summary (checks.md), on the link-pair: forwarded media, from a job or a registration, are
// stored on the media host H with origin `forwarded` naming the link while the forwarding device F holds a reference
// and no copy (MGEN-C-005.5, MGEN-C-055.4); a retried registration makes one item, an offline one is refused and stores
// nothing, and deleting the only chat that references a registered item deletes it on H (MGEN-C-055.5 to .7); F tells
// its own clients about its forwarded items (MGEN-C-057.7); F's storage summary is H's summary for the link, and names H
// while it cannot be reached (MGEN-C-058.4).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-timeout=180000 src/media/test/forward-media.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MediaRecord } from './test-support/contract-client'
import { acceptedJobId, jobEnd, unlessRefused } from './test-support/forward-jobs'
import { bootLinkPair, chatSubmission, chatWithMessages, HOST_KEY_ID, HOST_KEY_NAME, HOST_MACHINE, hostJobId, type LinkPair } from './test-support/forward-pair'
import { copiesOf, filesUnder, newFiles } from './test-support/forward-storage'
import { until } from './test-support/forward-wait'
import { textToImage } from './test-support/media-daemon'
import { fixtureBytes, specStrings } from './test-support/vectors'

const STRINGS = specStrings()
const REGISTER = '/api/link/v1/media'
const PNG = { bytes: fixtureBytes('input-4x4.png'), filename: 'input-4x4.png', declaredType: 'image/png' }
const SECOND_PNG = { bytes: fixtureBytes('output-second.png'), filename: 'output-second.png', declaredType: 'image/png' }

/** The origin of an item H stores for F: kind `forwarded`, naming F's link (its key's ID or name on H). */
function assertForwardedOrigin(record: MediaRecord, what: string): void {
  assert.equal(record.origin?.kind, 'forwarded', `${what}: origin ${JSON.stringify(record.origin)}`)
  const names = JSON.stringify(record.origin)
  assert.ok(names.includes(HOST_KEY_ID) || names.includes(HOST_KEY_NAME), `${what}: the origin names the link: ${names}`)
}

/** H's items as F's link token lists them. */
async function hostItemsForLink(pair: LinkPair): Promise<string[]> {
  const listing = await pair.hostAsLink.list()
  assert.equal(listing.status, 200, `H's listing as F's link token answered ${listing.status}: ${JSON.stringify(listing.body)}`)
  return listing.body.items.map((item) => item.id)
}

/** Runs one forwarded job from a new chat on F to its end, returning F's media IDs and H's job ID. */
async function forwardedJobDone(pair: LinkPair, prompt: string, ownHostJobs: string[] = []): Promise<{ media: string[]; hostJob: string }> {
  const events = pair.forwarder.subscribe()
  const chat = chatWithMessages(pair.forwarder, [prompt])
  const before = pair.hostBackend.accepted.filter((a) => !ownHostJobs.includes(a.job.id)).length
  const job = acceptedJobId(await pair.forwarder.client.submit(chatSubmission(prompt, chat.conversation, chat.messages[0])), `forwarded "${prompt}"`)
  const end = jobEnd(await events.waitForEnd(job, 30_000))
  assert.equal(end.state, 'done', `forwarded "${prompt}" ended ${JSON.stringify(end)}`)
  events.close()
  return { media: end.mediaIds, hostJob: hostJobId(pair, ownHostJobs, before) }
}

test("MGEN-C-005.5 a forwarded job's media are stored on the media host with origin forwarded, and the forwarding device holds a reference, not a copy", async () => {
  const pair = await bootLinkPair()
  try {
    const { media, hostJob } = await forwardedJobDone(pair, 'fox')
    assert.equal(media.length, 1, 'one item on F')
    const hostItem = (await pair.host.client.status(hostJob)).body.media_ids[0]
    const record = await pair.host.client.mediaRead(hostItem)
    assert.equal(record.status, 200, `H reads its item: ${JSON.stringify(record.body)}`)
    assertForwardedOrigin(record.body, "H's record")
    const hostBytes = (await pair.host.client.mediaFile(hostItem)).bytes
    assert.ok(copiesOf(pair.host.dataDir, hostBytes).length > 0, 'control: the storage probe finds the file on H')
    assert.deepEqual(copiesOf(pair.forwarder.dataDir, hostBytes), [], "F's storage holds no file of that size or hash")
    const onPhone = await pair.forwarder.client.mediaFile(media[0])
    assert.equal(onPhone.status, 200, 'F reads the item')
    assert.ok(onPhone.bytes.equals(hostBytes), "F's read returns H's bytes")
  } finally {
    await pair.stop()
  }
})

test('MGEN-C-055.4 registering a PNG on the forwarding device stores it on the media host as forwarded, with a reference and no copy on the device', async () => {
  const pair = await bootLinkPair()
  try {
    const chat = chatWithMessages(pair.forwarder, ['import'])
    const registered = await pair.forwarder.client.register(PNG, { origin: { kind: 'chat', conversation: chat.conversation, message: chat.messages[0] } })
    assert.ok(registered.status < 300 && typeof registered.body.id === 'string', `registration answered ${registered.status}: ${JSON.stringify(registered.body)}`)

    const onHost = await hostItemsForLink(pair)
    assert.equal(onHost.length, 1, 'one item on H for the link')
    const record = await pair.host.client.mediaRead(onHost[0])
    assertForwardedOrigin(record.body, "H's record")
    assert.ok((await pair.host.client.mediaFile(onHost[0])).bytes.equals(PNG.bytes), 'H stores the file')
    assert.ok(copiesOf(pair.host.dataDir, PNG.bytes).length > 0, 'control: the storage probe finds the file on H')
    assert.deepEqual(copiesOf(pair.forwarder.dataDir, PNG.bytes), [], "F's storage holds no file of that size or hash")
    const onPhone = await pair.forwarder.client.mediaFile(registered.body.id)
    assert.ok(onPhone.bytes.equals(PNG.bytes), "F's read is byte-identical to the original")
  } finally {
    await pair.stop()
  }
})

test('MGEN-C-055.5 a forwarded registration retried after a dropped answer creates one item on the media host', async () => {
  const pair = await bootLinkPair()
  try {
    const chat = chatWithMessages(pair.forwarder, ['import'])
    const before = (await hostItemsForLink(pair)).length
    pair.proxy.dropNextAnswer({ method: 'POST', path: REGISTER })
    const registering = pair.forwarder.client.register(SECOND_PNG, { origin: { kind: 'chat', conversation: chat.conversation, message: chat.messages[0] } })
    const retried = pair.proxy.waitForRequests((r) => r.method === 'POST' && r.path === REGISTER, 2, 'F to retry the registration', 60_000)
    await unlessRefused(retried, registering, 'the forwarded registration')
    acceptedJobId(await registering, 'the forwarded registration')

    const uploads = pair.proxy.requestsTo(REGISTER, 'POST')
    assert.equal(uploads[0].dropped, true, 'H received the first upload and its answer was dropped')
    assert.ok(uploads[0].requestKey, 'the upload carries a request key')
    assert.ok(uploads.every((u) => u.requestKey === uploads[0].requestKey), 'the retry carries the same request key')
    assert.equal((await hostItemsForLink(pair)).length, before + 1, "H's listing for the link grew by exactly one item")
  } finally {
    await pair.stop()
  }
})

test("MGEN-C-055.6 a forwarded registration with the media host offline is refused forward_unreachable naming the machine and stores nothing anywhere", async () => {
  const pair = await bootLinkPair()
  try {
    const chat = chatWithMessages(pair.forwarder, ['import'])
    const phoneBefore = filesUnder(pair.forwarder.dataDir)
    const hostBefore = filesUnder(pair.host.dataDir)
    pair.proxy.cut()
    const answer = await pair.forwarder.client.register(PNG, { origin: { kind: 'chat', conversation: chat.conversation, message: chat.messages[0] } })
    assert.equal(answer.failure?.category, 'forward_unreachable', `refused: ${answer.status} ${JSON.stringify(answer.body)}`)
    assert.equal(answer.failure?.reason, STRINGS['mgen.error.forward_unreachable'].replace('{machine}', HOST_MACHINE))
    const phoneListing = await pair.forwarder.client.list()
    assert.equal(phoneListing.status, 200, `F's listing answered ${phoneListing.status}`)
    assert.deepEqual(phoneListing.body.items, [], "F's listing shows nothing new")
    assert.deepEqual(newFiles(pair.forwarder.dataDir, phoneBefore), [], 'no file on F, temporary ones included')

    pair.proxy.restore()
    assert.deepEqual(await hostItemsForLink(pair), [], "H's listing shows nothing new")
    assert.deepEqual(newFiles(pair.host.dataDir, hostBefore), [], 'no file on H, temporary ones included')
    assert.equal(pair.proxy.requestsTo(REGISTER, 'POST').length, 0, 'no upload reached H')
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
})

test('MGEN-C-055.7 deleting on the forwarding device the only chat that references a forwarded registered item deletes it on the media host', async () => {
  const pair = await bootLinkPair()
  try {
    const chat = chatWithMessages(pair.forwarder, ['import'])
    const registered = await pair.forwarder.client.register(PNG, { origin: { kind: 'chat', conversation: chat.conversation, message: chat.messages[0] } })
    assert.ok(registered.status < 300, `registration answered ${registered.status}: ${JSON.stringify(registered.body)}`)
    const [hostItem] = await hostItemsForLink(pair)
    assert.ok(hostItem, 'the item is on H')

    const deleted = await pair.forwarder.client.call('DELETE', `/conversations/${chat.conversation}`)
    assert.equal(deleted.status, 200, 'the chat is deleted on F')
    const deletePath = `${REGISTER}/${hostItem}`
    await pair.proxy.waitForRequests((r) => r.method === 'DELETE' && r.path === deletePath, 1, 'the delete to reach H')
    await until(async () => ((await hostItemsForLink(pair)).includes(hostItem) ? undefined : true), "the item to leave H's listing")
    assert.equal(pair.proxy.requestsTo(deletePath, 'DELETE').length, 1, 'one delete for it')
  } finally {
    await pair.stop()
  }
})

test("MGEN-C-057.7 the forwarding device sends media.added and media.deleted for its forwarded items to its own clients, and nothing for the host's own", async () => {
  const pair = await bootLinkPair()
  try {
    const notices = pair.forwarder.subscribe()
    const hostOwn = acceptedJobId(await pair.host.client.submit(textToImage('host own')), "H's own job")
    const chat = chatWithMessages(pair.forwarder, ['m1', 'm2'])
    const runOn = async (message: string): Promise<string> => {
      const job = acceptedJobId(await pair.forwarder.client.submit(chatSubmission(`picture for ${message}`, chat.conversation, message)), `forwarded from ${message}`)
      const [item] = jobEnd(await notices.waitForEnd(job, 30_000)).mediaIds
      await notices.waitFor((e) => e.event === 'media.added' && e.data.id === item, `media.added for ${item}`)
      assert.equal((await pair.forwarder.client.mediaRead(item)).status, 200, 'the item reads when its notice arrives')
      return item
    }

    const first = await runOn(chat.messages[0])
    assert.ok((await pair.forwarder.client.deleteMedia(first)).status < 300, 'single delete on F')
    await notices.waitFor((e) => e.event === 'media.deleted' && e.data.id === first, `media.deleted for ${first}`)
    const second = await runOn(chat.messages[1])
    assert.equal((await pair.forwarder.client.call('DELETE', `/conversations/${chat.conversation}`)).status, 200, 'the chat is deleted on F')
    await notices.waitFor((e) => e.event === 'media.deleted' && e.data.id === second, `media.deleted for ${second}`)

    const hostOwnMedia = await until(async () => {
      const status = await pair.host.client.status(hostOwn)
      return status.body.state === 'done' ? status.body.media_ids : undefined
    }, "H's own job to finish")
    const ids = (name: string) => notices.named(name).map((e) => e.data.id)
    assert.deepEqual(ids('media.added'), [first, second], 'one media.added per forwarded item')
    assert.deepEqual(ids('media.deleted'), [first, second], 'one media.deleted per forwarded item')
    assert.ok(hostOwnMedia.every((id) => !ids('media.added').includes(id) && !ids('media.deleted').includes(id)), "no notice for H's own item")
  } finally {
    await pair.stop()
  }
})

test("MGEN-C-058.4 the forwarding device's storage summary equals the media host's summary for the link, and names the host while it is down", async () => {
  const pair = await bootLinkPair()
  try {
    const hostEvents = pair.host.subscribe()
    const hostOwn = acceptedJobId(await pair.host.client.submit(textToImage('host own')), "H's own job")
    assert.equal(jobEnd(await hostEvents.waitForEnd(hostOwn)).state, 'done', "H's own item is stored")
    await forwardedJobDone(pair, 'one', [hostOwn])
    await forwardedJobDone(pair, 'two', [hostOwn])

    const phone = await pair.forwarder.client.summary()
    const host = await pair.hostAsLink.summary()
    assert.equal(phone.status, 200, `F's summary answered ${phone.status}: ${JSON.stringify(phone.body)}`)
    const totals = (s: typeof phone.body) => ({ total: s.total, image: s.image, video: s.video })
    assert.deepEqual(totals(phone.body), totals(host.body), "F's summary equals H's for the link, field by field")
    assert.equal(phone.body.total.count, 2, "F's two forwarded items only, not H's own")

    pair.proxy.cut()
    const offline = await pair.forwarder.client.summary()
    assert.equal(offline.body.host_unreachable?.machine, HOST_MACHINE, `host_unreachable naming H: ${JSON.stringify(offline.body)}`)
    assert.ok(JSON.stringify(offline.body).includes(STRINGS['mgen.media.host_unreachable'].replace('{machine}', HOST_MACHINE)))

    pair.proxy.restore()
    const back = await until(async () => {
      const summary = await pair.forwarder.client.summary()
      return summary.status === 200 && !summary.body.host_unreachable ? summary : undefined
    }, "F's summary after the link returns", 60_000)
    assert.deepEqual(totals(back.body), totals(host.body), "back to H's summary")
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
})
