// flow:mgch-regenerate (MGCH-C-080.1, .2, .4), forced half, and flow:mgch-edit-branches (MGCH-C-081.1-.3): Regenerate
// of a forced reply and an edit whose new text starts with `/image ` go through `/continue`'s forced branch
// (forced-send.ts, resubmit.ts): a new job of the same request in the new version, no model request, and the earlier
// version keeps its media. MGCH-C-080.3 (a tool reply's Regenerate) is the tool helper's.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { onlyMediaId, probeMedia } from './test-support/forced-branch'
import { acceptedForcedSend, jobRecord, onlyGenerationPart, sendForced, storedMessage } from './test-support/forced-send'

/** The chat's shown branch as roles and IDs. */
async function shownBranch(rig: ChatMediaRig, convId: string): Promise<string[]> {
  return (await rig.messages(convId)).map((m) => m.id)
}

async function activated(rig: ChatMediaRig, convId: string, messageId: string): Promise<void> {
  const answer = await rig.activate(convId, messageId)
  assert.ok(answer.status >= 200 && answer.status < 300, `activating ${messageId} answered ${answer.status} ${JSON.stringify(answer.body)}`)
}

describe('flow:mgch-regenerate (forced half)', () => {
  it('MGCH-C-080.1 Regenerate of the reply to /image a red fox submits one new text_to_image job "a red fox" in the new version, with no model request', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-080.1' })
    const conv = await rig.conversation()
    const first = await sendForced(rig, conv, { content: '/image a red fox' })
    await onlyMediaId(rig, first)

    const regenerated = await acceptedForcedSend(rig.continueTurn(conv, { regenerate: true, messageId: first.assistantMessageId }))
    await rig.ended(regenerated.jobId)

    assert.notEqual(regenerated.assistantMessageId, first.assistantMessageId, 'a new version of the reply')
    assert.notEqual(regenerated.jobId, first.jobId, 'a new job')
    const record = await jobRecord(rig, regenerated.jobId)
    assert.deepEqual(
      { mode: record.mode, prompt: record.requested.prompt, origin: record.origin },
      { mode: 'text_to_image', prompt: 'a red fox', origin: { kind: 'chat', conversation: conv, message: regenerated.assistantMessageId } },
    )
    assert.equal(rig.backend.accepted.length, 2, 'exactly one new job')
    assert.equal(rig.script.requests.length, 0, 'the model received no request')
  })

  it("MGCH-C-080.2 switching back to the earlier version shows its part with m1, whose bytes are unchanged", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-080.2' })
    const conv = await rig.conversation()
    const first = await sendForced(rig, conv, { content: '/image a red fox' })
    const m1 = await onlyMediaId(rig, first)
    const bytesBefore = (await rig.client.mediaFile(m1)).bytes
    const regenerated = await acceptedForcedSend(rig.continueTurn(conv, { regenerate: true, messageId: first.assistantMessageId }))
    await rig.ended(regenerated.jobId)
    await regenerated.turn.finished()

    await activated(rig, conv, first.assistantMessageId)

    assert.deepEqual(await shownBranch(rig, conv), [first.userMessageId, first.assistantMessageId], 'the earlier version is shown')
    const part = onlyGenerationPart(await storedMessage(rig, conv, first.assistantMessageId))
    assert.deepEqual({ jobId: part.jobId, items: part.mediaItems.map((m) => m.id) }, { jobId: first.jobId, items: [m1] })
    const read = await rig.client.mediaRead(m1)
    assert.equal(read.body.deleted ?? false, false, 'm1 is still live')
    assert.ok((await rig.client.mediaFile(m1)).bytes.equals(bytesBefore), "m1's bytes are unchanged")
  })

  it('MGCH-C-080.4 a Regenerate of a forced job sent with an empty seed requests no seed and runs with a newly drawn one', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-080.4' })
    const conv = await rig.conversation()
    const first = await sendForced(rig, conv, { content: '/image a red fox' })
    await onlyMediaId(rig, first)
    const firstRecord = await jobRecord(rig, first.jobId)

    const regenerated = await acceptedForcedSend(rig.continueTurn(conv, { regenerate: true, messageId: first.assistantMessageId }))
    await rig.ended(regenerated.jobId)

    const record = await jobRecord(rig, regenerated.jobId)
    assert.equal(record.requested.seed ?? null, null, 'the regenerated job requests no seed (vector mgch_resubmit/rs-004)')
    assert.equal(typeof record.resolved.seed, 'number', 'it runs with a resolved seed')
    assert.notEqual(record.resolved.seed, firstRecord.resolved.seed, "the seed was drawn again, not copied from the first job's run")
  })
})

describe('flow:mgch-edit-branches', () => {
  it('MGCH-C-081.1 editing /image a fox to /image a wolf submits a text_to_image job "a wolf" whose origin is in the new branch', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-081.1' })
    const conv = await rig.conversation()
    const fox = await sendForced(rig, conv, { content: '/image a fox' })
    await onlyMediaId(rig, fox)

    const wolf = await acceptedForcedSend(rig.continueTurn(conv, { edit: { messageId: fox.userMessageId, content: '/image a wolf' } }))
    await rig.ended(wolf.jobId)
    await wolf.turn.finished()

    const record = await jobRecord(rig, wolf.jobId)
    assert.deepEqual(
      { mode: record.mode, prompt: record.requested.prompt, origin: record.origin },
      { mode: 'text_to_image', prompt: 'a wolf', origin: { kind: 'chat', conversation: conv, message: wolf.assistantMessageId } },
    )
    assert.deepEqual(await shownBranch(rig, conv), [wolf.userMessageId, wolf.assistantMessageId], 'the new branch is shown')
    assert.equal((await storedMessage(rig, conv, wolf.userMessageId)).content, '/image a wolf')
    assert.equal(rig.script.requests.length, 0, 'the model received no request')
  })

  it('MGCH-C-081.2 after the edit the old branch still shows the fox image f1', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-081.2' })
    const conv = await rig.conversation()
    const fox = await sendForced(rig, conv, { content: '/image a fox' })
    const f1 = await onlyMediaId(rig, fox)
    const wolf = await acceptedForcedSend(rig.continueTurn(conv, { edit: { messageId: fox.userMessageId, content: '/image a wolf' } }))
    await rig.ended(wolf.jobId)
    await wolf.turn.finished()

    await activated(rig, conv, fox.userMessageId)

    assert.deepEqual(await shownBranch(rig, conv), [fox.userMessageId, fox.assistantMessageId], 'the old branch is shown')
    const part = onlyGenerationPart(await storedMessage(rig, conv, fox.assistantMessageId))
    assert.deepEqual(part.mediaItems.map((m) => m.id), [f1])
    assert.equal((await rig.client.mediaRead(f1)).body.deleted ?? false, false, 'f1 is still live')
  })

  it('MGCH-C-081.3 editing a later message keeps the earlier cat image c1 in the new branch; the media store neither counts nor stores anything new', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-081.3' })
    const conv = await rig.conversation()
    const cat = await sendForced(rig, conv, { content: '/image a cat' })
    const c1 = await onlyMediaId(rig, cat)
    rig.script.next({ text: 'It is a cat.' })
    const describe = await rig.send(conv, { content: 'describe it' }).finished()
    const question = String((await describe.waitForEvent('meta')).data.userMessageId)
    const before = await probeMedia(rig)

    rig.script.next({ text: "C'est un chat." })
    const edited = await rig.continueTurn(conv, { edit: { messageId: question, content: 'describe it in French' } }).finished()
    assert.equal(edited.replyText(), "C'est un chat.", 'precondition: the edited question was answered')

    const shown = await rig.messages(conv)
    assert.deepEqual(
      shown.map((m) => m.content).slice(-2),
      ['describe it in French', "C'est un chat."],
      'the new branch is shown',
    )
    const catReply = shown.find((m) => m.role === 'assistant' && (m.generationParts ?? []).length > 0)
    assert.ok(catReply, 'the new branch still holds the cat reply')
    assert.deepEqual(onlyGenerationPart(catReply).mediaItems.map((m) => m.id), [c1], 'with media item c1')
    assert.deepEqual(await probeMedia(rig), before, 'item count, stored bytes, files and store announcements are unchanged')
  })
})
