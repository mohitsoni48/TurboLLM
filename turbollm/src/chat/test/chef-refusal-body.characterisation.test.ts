// characterisation (RP-32, CHEF-C-010, CHEF-C-011.5 base half, CHEF-C-011.6): contract:chef-chat-refusal-body and
// contract:chef-media-routes-body-unchanged. A chat refusal that does not come from media generation keeps its status
// and `{code, message}` body; a refused submission on the media routes keeps the parent's body; the parent's body
// builder gives the `code` a refused forced send carried before the change (rb-007, rb-008), which becomes its
// `reason_key`. Every test passes on the base commit and after the change.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { failureBody } from '../../media/http/refusal'
import { textToImage } from '../../media/test/test-support/media-daemon'
import { ChatMediaRig, REMOTE_CHAT_GRANT } from '../media/test/test-support/chat-media-rig'
import { chefCase } from './test-support/chef-vectors'
import { errorOf, fillQueueToMax, heldReply, messageCount, refusalOf, SEND_IN_FLIGHT_MESSAGE, STOP_FIRST_MESSAGE } from './test-support/chef-chat'

interface BodyInput {
  route: string
  refusal: { kind: string; category: string; capability?: string; machine?: string; fields?: { field: string; rule: string }[] }
}

/** The parent's body for vector case `id`'s refusal. */
function parentBody(id: string): unknown {
  const { refusal } = chefCase<BodyInput>('chef_refusal_body', id).input
  return failureBody(refusal.category, { capability: refusal.capability, machine: refusal.machine, fields: refusal.fields })
}

describe('contract:chef-chat-refusal-body (characterisation)', () => {
  it('CHEF-C-010.1 a send to a conversation that does not exist answers 404 with error exactly {code: not_found, message: "Conversation not found."} (rb-001)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-010.1' })
    const missing = await refusalOf(rig.send('no-such-chat', { content: 'hi' }))
    assert.deepEqual(missing, { status: 404, error: chefCase('chef_refusal_body', 'rb-001').expect.error })
  })

  it('CHEF-C-010.2 a send while the reply streams answers 409 with error exactly {code: generation_in_flight, message} and stores nothing; continue and regenerate keep their own bodies (rb-002)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-010.2' })
    const conv = await rig.conversation()
    const first = await heldReply(rig, conv)
    const before = await messageCount(rig, conv)

    const busy = await refusalOf(rig.send(conv, { content: 'second' }))
    const continued = await refusalOf(rig.continueTurn(conv, { regenerate: true }))
    const regenerated = await rig.json('POST', `/api/v1/conversations/${encodeURIComponent(conv)}/regenerate`, {})

    assert.deepEqual(busy, { status: 409, error: chefCase('chef_refusal_body', 'rb-002').expect.error })
    assert.deepEqual(continued, { status: 409, error: { code: 'generation_in_flight', message: SEND_IN_FLIGHT_MESSAGE } })
    assert.deepEqual({ status: regenerated.status, error: errorOf(regenerated.body) }, { status: 409, error: { code: 'generation_in_flight', message: STOP_FIRST_MESSAGE } })
    assert.equal(await messageCount(rig, conv), before, 'the chat gains no message')
    rig.script.releaseHeld()
    await first.finished()
  })
})

describe('contract:chef-media-routes-body-unchanged (characterisation)', () => {
  it('CHEF-C-011.6 refused submissions on the media routes answer exactly the parent body, with no message or reason_key (rb-009)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-011.6' })
    const remote = rig.remote(REMOTE_CHAT_GRANT)

    const invalid = await rig.json('POST', '/api/v1/media-generation/jobs', textToImage(''))
    const denied = await rig.json('POST', '/api/v1/media-generation/jobs', textToImage('a fox'), { caller: remote })
    await fillQueueToMax(rig)
    const full = await rig.json('POST', '/api/v1/media-generation/jobs', textToImage('a fox'))

    assert.equal(invalid.status, 400)
    assert.deepEqual(errorOf(invalid.body).category, 'invalid_input')
    assert.deepEqual({ status: denied.status, body: denied.body }, { status: 403, body: parentBody('rb-009') })
    assert.deepEqual(denied.body, chefCase('chef_refusal_body', 'rb-009').expect)
    assert.deepEqual({ status: full.status, body: full.body }, { status: 429, body: failureBody('queue_full') })
    for (const [name, answer] of Object.entries({ invalid, denied, full })) {
      const keys = Object.keys(errorOf(answer.body))
      assert.equal(keys.includes('message') || keys.includes('reason_key'), false, `${name} carries no message or reason_key: ${keys.join(', ')}`)
    }
  })

  it('CHEF-C-011.5 base half: the parent body builder gives the code a refused forced send carried before the change (rb-007, rb-008)', () => {
    assert.deepEqual(parentBody('rb-007'), chefCase('chef_refusal_body', 'rb-007').expect)
    assert.deepEqual(parentBody('rb-008'), chefCase('chef_refusal_body', 'rb-008').expect)
  })
})
