// flow:chef-claims characterisation (CHEF-C-050, CHEF-C-052, CHEF-C-054.2, .4, .5): a held chat refuses another turn
// and stores nothing, a forced send's request key answers its stored reply and job, a forced reply whose run has
// started does not hold the chat, and the deactivate-only regenerate route answers as today. Passes on the base and
// after the change. CHEF-C-050.2 (compaction) is played by vector chef_claims cl-002 and cl-017.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fixtureBytes } from '../../media/test/test-support/vectors'
import { AttachmentJanitor } from '../attachment-janitor'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { pngDataUrl, sendForced } from '../media/test/test-support/forced-send'
import { finishedForcedReply, heldReply, messageCount, refusalOf, SEND_IN_FLIGHT_MESSAGE, STOP_FIRST_MESSAGE } from './test-support/chef-chat'

const IMAGE_BYTES = fixtureBytes('input-4x4.png')
const IMAGE = () => pngDataUrl(IMAGE_BYTES)
/** The daemon's own janitor grace period (attachment-janitor.ts, one hour). */
const JANITOR_GRACE_MS = 60 * 60_000

/** Where the daemon's attachment store keeps an image of `bytes`: its content-addressed file in the data directory. */
function attachmentFileOf(rig: ChatMediaRig, bytes: Buffer, ext: string): string {
  return join(rig.daemon.dataDir, 'attachments', `${createHash('sha256').update(bytes).digest('hex')}.${ext}`)
}

describe('flow:chef-claims (characterisation)', () => {
  it('CHEF-C-050.1 a send during a streaming reply answers 409 generation_in_flight and the chat gains no message', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-050.1' })
    const conv = await rig.conversation()
    const held = await heldReply(rig, conv)
    const before = await messageCount(rig, conv)
    const refused = await refusalOf(rig.send(conv, { content: 'second' }))
    assert.deepEqual(refused, { status: 409, error: { code: 'generation_in_flight', message: SEND_IN_FLIGHT_MESSAGE } })
    assert.equal(await messageCount(rig, conv), before)
    rig.script.releaseHeld()
    await held.finished()
  })

  it('CHEF-C-050.3 a send with an image refused 409 generation_in_flight stores no message', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-050.3' })
    const conv = await rig.conversation()
    const held = await heldReply(rig, conv)
    const before = await messageCount(rig, conv)
    const refused = await refusalOf(rig.send(conv, { content: 'look', images: [IMAGE()] }))
    assert.equal(refused.status, 409)
    assert.equal(refused.error.code, 'generation_in_flight')
    assert.equal(await messageCount(rig, conv), before)
    rig.script.releaseHeld()
    await held.finished()
  })

  it('CHEF-C-050.3 the image file a send refused 409 generation_in_flight wrote is left for the attachment janitor, which removes it past its age limit', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-050.3' })
    const conv = await rig.conversation()
    const imageFile = attachmentFileOf(rig, IMAGE_BYTES, 'png')
    const held = await heldReply(rig, conv)
    assert.equal(existsSync(imageFile), false, 'no file holds the image before the send')
    const refused = await refusalOf(rig.send(conv, { content: 'look', images: [IMAGE()] }))
    assert.equal(refused.status, 409)
    assert.equal(refused.error.code, 'generation_in_flight')
    assert.equal(existsSync(imageFile), true, 'the image file the refused send wrote is still present after the answer')
    rig.script.releaseHeld()
    await held.finished()
    // The janitor, built as boot builds it, spares an unreferenced file younger than its grace period; ageing the file
    // past it stands in for the clock moving on.
    const pastAgeLimit = new Date(Date.now() - 2 * JANITOR_GRACE_MS)
    utimesSync(imageFile, pastAgeLimit, pastAgeLimit)
    const swept = await new AttachmentJanitor({ db: rig.daemon.deps.db, log: () => {} }).run()
    assert.equal(swept?.deleted, 1, 'the janitor deletes the one file no message names')
    assert.equal(existsSync(imageFile), false, 'the image file is gone after the janitor runs')
  })

  it('CHEF-C-052.1 a forced send resent with its request key after it was answered returns the same reply and job, and the chat holds one reply', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-052.1' })
    const conv = await rig.conversation()
    const first = await sendForced(rig, conv, { content: '/image a fox', requestKey: 'same' })
    await rig.ended(first.jobId)
    await first.turn.finished()
    const again = await sendForced(rig, conv, { content: '/image a fox', requestKey: 'same' })
    await again.turn.finished()
    assert.deepEqual({ reply: again.assistantMessageId, job: again.jobId }, { reply: first.assistantMessageId, job: first.jobId })
    assert.equal((await rig.read(conv)).messages.filter((m) => m.role === 'assistant').length, 1)
  })

  it('CHEF-C-052.2 two forced sends with one request key started together make one job and one reply', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-052.2' })
    const conv = await rig.conversation()
    const [a, b] = await Promise.all([sendForced(rig, conv, { content: '/image a fox', requestKey: 'pair' }), sendForced(rig, conv, { content: '/image a fox', requestKey: 'pair' })])
    await rig.ended(a.jobId)
    await Promise.all([a.turn.finished(), b.turn.finished()])
    assert.deepEqual({ reply: b.assistantMessageId, job: b.jobId }, { reply: a.assistantMessageId, job: a.jobId })
    assert.equal(rig.backend.accepted.length, 1, 'one job')
    assert.equal((await rig.read(conv)).messages.filter((m) => m.role === 'assistant').length, 1, 'one reply')
  })

  it("CHEF-C-054.2 a text send made while a forced reply's job runs, after its run started, is accepted", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-054.2' })
    const conv = await rig.conversation()
    rig.backend.next({ holdBeforeStep: 0 })
    const forced = await sendForced(rig, conv, { content: '/image a fox' })
    rig.script.next({ text: 'Sure.' })
    const text = rig.send(conv, { content: 'and a joke' })
    await text.finished()
    assert.equal(text.status, 200)
    rig.backend.release(forced.jobId)
    await rig.ended(forced.jobId)
    await forced.turn.finished()
  })

  it('CHEF-C-054.4 a forced Regenerate on a chat whose reply is streaming answers 409 generation_in_flight', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-054.4' })
    const conv = await rig.conversation()
    const forced = await finishedForcedReply(rig, conv)
    const held = await heldReply(rig, conv)
    const refused = await refusalOf(rig.continueTurn(conv, { regenerate: true, messageId: forced.assistantMessageId }))
    assert.equal(refused.status, 409)
    assert.equal(refused.error.code, 'generation_in_flight')
    rig.script.releaseHeld()
    await held.finished()
  })

  it('CHEF-C-054.5 the deactivate-only regenerate route answers ok on an idle chat and 409 "Stop generation first." on a held one', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-054.5' })
    const conv = await rig.conversation()
    rig.script.next({ text: 'An answer.' })
    await rig.send(conv, { content: 'hello' }).finished()
    const idle = await rig.json('POST', `/api/v1/conversations/${conv}/regenerate`, {})
    assert.deepEqual(idle, { status: 200, body: { ok: true } })
    const held = await heldReply(rig, conv)
    const busy = await rig.json('POST', `/api/v1/conversations/${conv}/regenerate`, {})
    assert.deepEqual(busy, { status: 409, body: { error: { code: 'generation_in_flight', message: STOP_FIRST_MESSAGE } } })
    rig.script.releaseHeld()
    await held.finished()
  })
})
