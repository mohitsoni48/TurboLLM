// contract:mgch-forced-commands (MGCH-C-010.1-.5), daemon half: a message that starts with `/image ` or `/video `
// is a forced generation, decided by the chat API (send-route.ts) and submitted by forced-send.ts with no model
// request. Also the owner clarifications SF-21 (a forced reply does not hold its chat) and SF-22 (it works with no
// chat model loaded). The web composer half (the skill `image` is not turned on by the composer) is another helper's.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fixtureBytes } from '../../../media/test/test-support/vectors'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { FEATURE_DEADLINE_MS, jobRecord, lastUserText, onlyGenerationPart, pngDataUrl, seedSkill, sendForced, storedMessage } from './test-support/forced-send'

const SEEDED_SKILL_INSTRUCTIONS = 'Describe images in detail.'

describe('contract:mgch-forced-commands', () => {
  it('MGCH-C-010.1 /image a red fox submits one text_to_image job with prompt "a red fox" and sends nothing to the model', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-010.1' })
    const conv = await rig.conversation()

    const forced = await sendForced(rig, conv, { content: '/image a red fox' })
    await rig.ended(forced.jobId)

    const record = await jobRecord(rig, forced.jobId)
    assert.deepEqual({ mode: record.mode, prompt: record.requested.prompt }, { mode: 'text_to_image', prompt: 'a red fox' })
    assert.deepEqual(record.origin, { kind: 'chat', conversation: conv, message: forced.assistantMessageId }, 'the job names the forced reply as its origin')
    assert.equal(rig.backend.accepted.length, 1, 'exactly one job reached the backend')
    assert.equal(rig.script.requests.length, 0, 'the model received no request for a forced send')
  })

  it('MGCH-C-010.1 (SF-22) /image a red fox submits its job with no chat model loaded', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-010.1 (SF-22)', loadModel: false })
    const conv = await rig.conversation()

    const forced = await sendForced(rig, conv, { content: '/image a red fox' })
    await rig.ended(forced.jobId)

    const record = await jobRecord(rig, forced.jobId)
    assert.deepEqual({ mode: record.mode, prompt: record.requested.prompt }, { mode: 'text_to_image', prompt: 'a red fox' })
    assert.equal(rig.script.requests.length, 0, 'no model was asked')
  })

  it('MGCH-C-010.2 /video a red fox with one image submits an image_to_video job whose input bytes are that image', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-010.2' })
    const conv = await rig.conversation()
    const input = fixtureBytes('input-4x4.png')

    const forced = await sendForced(rig, conv, { content: '/video a red fox', images: [pngDataUrl(input)] })
    await rig.waitForAccepted(1, FEATURE_DEADLINE_MS)

    const record = await jobRecord(rig, forced.jobId)
    assert.deepEqual({ mode: record.mode, prompt: record.requested.prompt }, { mode: 'image_to_video', prompt: 'a red fox' })
    const received = rig.backend.accepted[0].inputs.image?.bytes
    assert.ok(received, 'the backend received an input image')
    assert.ok(Buffer.from(received).equals(input), 'the input bytes are those of input-4x4.png')
    assert.equal(rig.script.requests.length, 0, 'the model received no request')
  })

  it('MGCH-C-010.3 the user message reads "/image a red fox" exactly and its reply holds exactly one generation part and no text part', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-010.3' })
    const conv = await rig.conversation()

    const forced = await sendForced(rig, conv, { content: '/image a red fox' })
    await rig.ended(forced.jobId)
    await forced.turn.finished()

    const question = await storedMessage(rig, conv, forced.userMessageId)
    assert.equal(question.content, '/image a red fox')
    const reply = await storedMessage(rig, conv, forced.assistantMessageId)
    const part = onlyGenerationPart(reply)
    assert.deepEqual({ origin: part.origin, kind: part.kind, jobId: part.jobId }, { origin: 'forced', kind: 'owning', jobId: forced.jobId })
    assert.equal(reply.content, '', 'the reply holds no text')
    const textParts = (reply.parts ?? []).filter((p) => p.type === 'text')
    assert.deepEqual(textParts, [], 'the reply view holds no text part')
    assert.equal((await rig.messages(conv)).length, 2, 'the chat holds the question and its reply only')
  })

  it('MGCH-C-010.3 (SF-21) a second /image to the same chat is accepted while the first forced job still runs', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-010.3 (SF-21)' })
    const conv = await rig.conversation()
    rig.backend.next({ holdBeforeStep: 0 })

    const first = await sendForced(rig, conv, { content: '/image a red fox' })
    await rig.waitForAccepted(1, FEATURE_DEADLINE_MS)
    const second = await sendForced(rig, conv, { content: '/image a grey wolf' })

    assert.notEqual(second.jobId, first.jobId, 'the second send opened a job of its own')
    assert.equal((await jobRecord(rig, second.jobId)).requested.prompt, 'a grey wolf')
    rig.backend.release(first.jobId)
    await rig.ended(first.jobId)
  })

  it('MGCH-C-010.4 "please /image a fox" is one model request whose last user text is that message, after a forced send asked none', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-010.4' })
    const conv = await rig.conversation()
    const forced = await sendForced(rig, conv, { content: '/image a red fox' })
    await rig.ended(forced.jobId)
    await forced.turn.finished()
    assert.equal(rig.script.requests.length, 0, 'the forced send asked the model nothing')

    rig.script.next({ text: 'A fox, then.' })
    const plain = await rig.send(conv, { content: 'please /image a fox' }).finished()

    assert.equal(plain.named('part_added').length, 0, 'a token inside the text opens no generation part')
    assert.equal(rig.script.requests.length, 1, 'the model received exactly one request')
    assert.equal(lastUserText(rig.script.requests[0]), 'please /image a fox')
    assert.equal(rig.backend.accepted.length, 1, 'only the forced send made a job')
  })

  it('MGCH-C-010.5 with a skill "image" in the library, /image a red fox is still the command: a job, no model request, no skill turned on', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-010.5' })
    seedSkill(rig, 'image', SEEDED_SKILL_INSTRUCTIONS)
    const conv = await rig.conversation()

    const forced = await sendForced(rig, conv, { content: '/image a red fox' })
    await rig.ended(forced.jobId)
    await forced.turn.finished()

    const record = await jobRecord(rig, forced.jobId)
    assert.deepEqual({ mode: record.mode, prompt: record.requested.prompt }, { mode: 'text_to_image', prompt: 'a red fox' })
    assert.equal((await storedMessage(rig, conv, forced.userMessageId)).content, '/image a red fox')
    assert.equal(rig.script.requests.length, 0, 'the model received no request')
    const chat = await rig.read(conv)
    assert.deepEqual(chat.skillIds ?? [], [], 'no skill was turned on in the chat')
    const later = await rig.send(conv, { content: 'thanks' }).finished()
    assert.equal(later.named('error').length, 0, `the plain turn after it ran: ${JSON.stringify(later.named('error'))}`)
    assert.ok(!rig.script.requests.some((r) => r.raw.includes(SEEDED_SKILL_INSTRUCTIONS)), "the skill's instructions are in no model request")
  })

  it('MGCH-C-010.5 characterisation: "/imagine a fox" is plain text for the model (vector mgch_leading_token/lt-006)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-010.5 characterisation' })
    const conv = await rig.conversation()
    rig.script.next({ text: 'Imagining.' })

    const plain = await rig.send(conv, { content: '/imagine a fox' }).finished()

    assert.equal(plain.named('part_added').length, 0, 'no generation part')
    assert.equal(rig.script.requests.length, 1, 'the model answered it')
    assert.equal(lastUserText(rig.script.requests[0]), '/imagine a fox')
    assert.equal(rig.backend.accepted.length, 0, 'no job')
  })
})
