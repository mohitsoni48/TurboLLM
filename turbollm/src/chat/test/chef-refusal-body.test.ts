// contract:chef-media-refusal-body and contract:chef-media-refusal-status (RP-32, CHEF-C-011, CHEF-C-101): a forced
// send, a forced Regenerate and a generation part's Retry refused by media generation answer the status as today, and
// `error` holds `code` (the parent category), `message` (the parent's reason), `category`, `reason` and `reason_key`
// (the code the body carried before the change), plus `fields`, `capability` or `machine` when the parent names them.
// The base build answers the parent's body (`code` = reason key, no `message`), so these fail there.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bootLinkPair, HOST_MACHINE } from '../../media/test/test-support/forward-pair'
import { ChatMediaRig, REMOTE_CHAT_GRANT } from '../media/test/test-support/chat-media-rig'
import { ChatTurn } from '../media/test/test-support/chat-turn'
import { chatText } from '../media/test/test-support/chat-vectors'
import { acceptedForcedSend } from '../media/test/test-support/forced-send'
import { chefCase } from './test-support/chef-vectors'
import { errorOf, fillQueueToMax, finishedForcedReply, messageCount, refusalOf } from './test-support/chef-chat'

const MEDIA_KEYS = ['category', 'code', 'message', 'reason', 'reason_key']

function sortedKeys(error: Record<string, unknown>): string[] {
  return Object.keys(error).sort()
}

describe('contract:chef-media-refusal-body', () => {
  it('CHEF-C-011.1 "/image " with an empty prompt answers 400 with code and category invalid_input, message equal to reason, and fields naming prompt (rb-003)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-011.1' })
    const conv = await rig.conversation()
    const { status, error } = await refusalOf(rig.send(conv, { content: '/image ', requestKey: 'k1' }))

    assert.equal(status, 400)
    assert.deepEqual({ code: error.code, category: error.category, messageIsReason: error.message === error.reason }, { code: 'invalid_input', category: 'invalid_input', messageIsReason: true })
    assert.ok(Array.isArray(error.fields) && error.fields.some((f: { field?: string }) => f.field === 'prompt'), `fields name prompt: ${JSON.stringify(error.fields)}`)
    assert.deepEqual(error, chefCase('chef_refusal_body', 'rb-003').expect.error)
  })

  it('CHEF-C-011.2 output image from a credential without media:generate answers 403 with code permission_denied, capability media:generate and a non-empty message (rb-004)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-011.2' })
    const conv = await rig.conversation()
    const { status, error } = await refusalOf(rig.send(conv, { content: 'a fox', output: 'image', requestKey: 'k2' }, { caller: rig.remote(REMOTE_CHAT_GRANT) }))

    assert.equal(status, 403)
    assert.equal(error.code, 'permission_denied')
    assert.equal(error.capability, 'media:generate')
    assert.ok(typeof error.message === 'string' && error.message.length > 0, `a non-empty message: ${JSON.stringify(error)}`)
    assert.deepEqual(error, chefCase('chef_refusal_body', 'rb-004').expect.error)
  })

  it('CHEF-C-011.3 a forced send refused for a full queue answers 429 with code queue_full and message equal to string:mgen.error.queue_full; nothing is stored (rb-005)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-011.3' })
    const conv = await rig.conversation()
    await fillQueueToMax(rig)
    const before = await messageCount(rig, conv)
    const { status, error } = await refusalOf(rig.send(conv, { content: '/image a fox', requestKey: 'k3' }))

    assert.equal(status, 429)
    assert.deepEqual({ code: error.code, message: error.message }, { code: 'queue_full', message: chatText('mgen.error.queue_full') })
    assert.deepEqual(error, chefCase('chef_refusal_body', 'rb-005').expect.error)
    assert.equal(await messageCount(rig, conv), before, 'nothing is stored')
  })

  it('CHEF-C-011.4 a part Retry and a forced Regenerate refused for a full queue answer the same status and the same keys as the refused forced send', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-011.4' })
    const conv = await rig.conversation()
    const forced = await finishedForcedReply(rig, conv)
    await fillQueueToMax(rig)

    const full = await refusalOf(rig.send(conv, { content: '/image a fox', requestKey: 'k3' }))
    const retry = await rig.retryPart(conv, forced.assistantMessageId, forced.partId)
    const regenerate = await refusalOf(rig.continueTurn(conv, { regenerate: true, messageId: forced.assistantMessageId }))

    assert.deepEqual(sortedKeys(full.error), MEDIA_KEYS, 'the refused forced send carries the CHEF-C-011 keys')
    assert.deepEqual({ status: retry.status, keys: sortedKeys((retry.body.error ?? {}) as Record<string, unknown>) }, { status: full.status, keys: sortedKeys(full.error) }, 'part Retry')
    assert.deepEqual({ status: regenerate.status, keys: sortedKeys(regenerate.error) }, { status: full.status, keys: sortedKeys(full.error) }, 'forced Regenerate')
  })

  it("CHEF-C-011.5 error.reason_key of a refused forced send equals the code the same refusal carried before the change (rb-007's code)", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-011.5' })
    const conv = await rig.conversation()
    await fillQueueToMax(rig)
    const full = await refusalOf(rig.send(conv, { content: '/image a fox', requestKey: 'k3' }))
    const empty = await refusalOf(rig.send(conv, { content: '/image ', requestKey: 'k1' }))

    const before = (id: string) => (chefCase('chef_refusal_body', id).expect.error as Record<string, unknown>).code
    assert.deepEqual({ full: full.error.reason_key, empty: empty.error.reason_key }, { full: before('rb-007'), empty: before('rb-008') })
  })
})

describe('contract:chef-media-refusal-status', () => {
  // Owner clarify of CHEF-C-011.9: a fresh forced send with the forwarding link down answers 200 with a refused setup
  // part forward_unreachable on both builds, so the refusal body is checked through a part Retry, as for CHEF-C-095.
  // (On a forwarding device `forward_unreachable` is a setup category, src/chat/media/domain/setup-card.ts; the part
  // Retry is the chat route whose media refusal of a category outside the table answers 503 today.)
  it('CHEF-C-011.9 on a forwarding device a part Retry refused forward_unreachable answers 503 with the keys of CHEF-C-011 (rb-011); invalid_input keeps 400 (rb-015)', async () => {
    const pair = await bootLinkPair()
    try {
      const origin = pair.forwarder.origin
      const post = (path: string, body: Record<string, unknown>) => fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body) })
      const conv = ((await (await post('/api/v1/conversations', { title: 'C5' })).json()) as { id: string }).id
      const forced = await acceptedForcedSend(new ChatTurn(post(`/api/v1/conversations/${conv}/messages`, { content: '/image a fox', requestKey: 'u0' })))
      await forced.turn.finished()
      pair.proxy.cut()

      const retried = await post(`/api/v1/conversations/${conv}/messages/${forced.assistantMessageId}/parts/${forced.partId}/retry`, {})
      const unreachable = { status: retried.status, error: errorOf((await retried.json()) as Record<string, unknown>) }
      pair.proxy.restore()
      const inTable = await refusalOf(new ChatTurn(post(`/api/v1/conversations/${conv}/messages`, { content: '/image ', requestKey: 'u3' })))

      const expected = chefCase('chef_refusal_body', 'rb-011').expect as { error: Record<string, unknown>; status: number }
      const reason = chatText('mgen.error.forward_unreachable', { machine: HOST_MACHINE })
      assert.deepEqual(unreachable, { status: expected.status, error: { ...expected.error, message: reason, reason, machine: HOST_MACHINE } })
      assert.equal(inTable.status, 400, 'a category in the table keeps its own status')
    } finally {
      await pair.stop()
    }
  })
})
