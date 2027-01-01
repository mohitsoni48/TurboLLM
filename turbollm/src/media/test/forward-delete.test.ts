// flow:mgen-forward-delete-offline (checks.md), on the link-pair: the forwarding device F applies the last-reference
// rule to its own messages before it forwards a media delete. Deleting a chat whose forwarded item a fork on F still
// references sends H no delete for it (MGEN-C-053.9, vector mgen_reference_index ri-014), while the item no fork
// references is deleted on H (the control); deleting the last reference while H is offline queues the delete, which
// reaches H once the link returns, even across a restart of F (MGEN-C-053.5, ri-015). The fork's reference is written
// by the test-only reference hook of MGEN-C-115 through F's chat write, and the fork itself by F's real fork route.
// H's orphan-sweep half (the file going after H's grace period) is flow:mgen-media-delete's.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-timeout=180000 src/media/test/forward-delete.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acceptedJobId, jobEnd } from './test-support/forward-jobs'
import { bootLinkPair, chatSubmission, type LinkPair } from './test-support/forward-pair'
import { until } from './test-support/forward-wait'
import { referenceHook } from './test-support/references'

const MEDIA = '/api/link/v1/media'

/** Runs a forwarded job whose origin is message `message` of `conversation` on F; returns F's item and H's item. */
async function forwardedItem(pair: LinkPair, conversation: string, message: string): Promise<{ item: string; hostItem: string }> {
  const events = pair.forwarder.subscribe()
  const started = pair.hostBackend.accepted.length
  const job = acceptedJobId(await pair.forwarder.client.submit(chatSubmission(`for ${message}`, conversation, message)), `forwarded from ${message}`)
  const end = jobEnd(await events.waitForEnd(job, 30_000))
  events.close()
  assert.equal(end.state, 'done', `forwarded from ${message}: ${JSON.stringify(end)}`)
  const hostJob = pair.hostBackend.accepted[started].job.id
  const hostItem = (await pair.host.client.status(hostJob)).body.media_ids[0]
  return { item: end.mediaIds[0], hostItem }
}

async function hostListsForLink(pair: LinkPair): Promise<string[]> {
  const listing = await pair.hostAsLink.list()
  assert.equal(listing.status, 200, `H's listing as F's link token answered ${listing.status}`)
  return listing.body.items.map((i) => i.id)
}

async function deleteChatOnPhone(pair: LinkPair, conversation: string): Promise<void> {
  const deleted = await pair.forwarder.client.call('DELETE', `/conversations/${conversation}`)
  assert.equal(deleted.status, 200, `deleting chat ${conversation} on F answered ${deleted.status}`)
}

function deletesNaming(pair: LinkPair, hostItem: string): number {
  return pair.proxy.requests.filter((r) => r.method === 'DELETE' && r.path === `${MEDIA}/${hostItem}`).length
}

test('MGEN-C-053.9 deleting on the forwarding device a chat whose forwarded item a fork still references sends no delete for it to the media host', async () => {
  const pair = await bootLinkPair()
  try {
    const db = pair.forwarder.deps.db
    const d1 = db.createConversation({ title: 'D1' }).id
    const askP = db.addMessage(d1, 'user', 'make p').id
    const p = await forwardedItem(pair, d1, askP)
    const hook = await referenceHook('MGEN-C-053.9')
    const replyP = hook.addReferencingMessage(pair.forwarder.deps, { conversationId: d1, mediaIds: [p.item] }).messageId
    const askQ = db.addMessage(d1, 'user', 'make q').id
    const q = await forwardedItem(pair, d1, askQ)
    hook.addReferencingMessage(pair.forwarder.deps, { conversationId: d1, mediaIds: [q.item] })
    const fork = await pair.forwarder.client.call<{ id: string }>('POST', `/conversations/${d1}/fork`, { messageId: replyP })
    assert.equal(fork.status, 201, `Fork from here on F answered ${fork.status}`)

    await deleteChatOnPhone(pair, d1)
    await pair.proxy.waitForRequests((r) => r.method === 'DELETE' && r.path === `${MEDIA}/${q.hostItem}`, 1, 'the delete for q (the control)')
    await until(async () => ((await hostListsForLink(pair)).includes(q.hostItem) ? undefined : true), "q to leave H's listing")
    assert.equal(deletesNaming(pair, q.hostItem), 1, 'exactly one delete, for q')
    assert.equal(deletesNaming(pair, p.hostItem), 0, 'no delete naming p, which the fork still references')
    assert.ok((await hostListsForLink(pair)).includes(p.hostItem), "H still lists p for F's link")
    const onPhone = await pair.forwarder.client.mediaFile(p.item)
    const onHost = await pair.host.client.mediaFile(p.hostItem)
    assert.equal(onPhone.status, 200, 'p still reads on F')
    assert.ok(onPhone.bytes.equals(onHost.bytes), "p's bytes on F are H's")
  } finally {
    await pair.stop()
  }
})

test('MGEN-C-053.5 deleting on the forwarding device, while the media host is offline, the only chat referencing a forwarded item removes it on the host once the link returns', async () => {
  const pair = await bootLinkPair()
  try {
    const db = pair.forwarder.deps.db
    const d1 = db.createConversation({ title: 'D1' }).id
    const p = await forwardedItem(pair, d1, db.addMessage(d1, 'user', 'make p').id)

    pair.proxy.cut()
    await deleteChatOnPhone(pair, d1)
    // close() of F stands in for the hard kill of the method.
    await pair.restartForwarder()
    assert.ok((await hostListsForLink(pair)).includes(p.hostItem), 'while the link is cut, H still lists p')
    assert.equal(deletesNaming(pair, p.hostItem), 0, 'no delete reached H while cut')

    pair.proxy.restore()
    await pair.proxy.waitForRequests((r) => r.method === 'DELETE' && r.path === `${MEDIA}/${p.hostItem}`, 1, 'the queued delete for p', 60_000)
    await until(async () => ((await hostListsForLink(pair)).includes(p.hostItem) ? undefined : true), "p to leave H's listing")
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
})
