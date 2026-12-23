// contract:chef-input-reference (CHEF-C-095.1, CHEF-C-095.2, CHEF-C-110): an input image reference resolves as today
// once the chat's media port asks the media repository whether the chat references the item. Characterisation of
// MGCH-C-006: passes on the base (the port's own SELECT) and after RP-54 (the repository read). A generate call naming
// an image of its own chat submits an image to image job with that image's bytes; one naming another chat's image is
// refused invalid_input on input_image with no job.
//
// The forced send step (owner clarify of CHEF-C-095): a fresh forced send carries only data addresses or attachments,
// so the stored input reference of a generation part is resolved again through a forced Regenerate (the reply's
// attachment) and a part Retry (a tool part's `media:<id>`, which asks the media port whether the chat references it).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fixtureBytes } from '../../media/test/test-support/vectors'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import type { ChatTurn } from '../media/test/test-support/chat-turn'
import { acceptedForcedSend, jobRecord, pngDataUrl, sendForced } from '../media/test/test-support/forced-send'
import { GENERATE_IMAGE, type GeneratedItem, generateInChat, partAdded, partJob, sendToolTurn, structuredResult, turnMeta } from '../media/test/test-support/tool-flow'

const SECOND_OUTPUT = { outputs: [{ name: 'ComfyUI_00002_.png', declaredType: 'image/png', bytes: fixtureBytes('output-second.png') }] }
const OUT_OF_MEMORY = 'out of memory'

/** A tool part of `convId` whose call names `input.reference` and whose job failed, so its card offers Retry. */
async function failedToolPart(rig: ChatMediaRig, convId: string, input: GeneratedItem, callId: string): Promise<{ replyId: string; partId: string }> {
  rig.backend.next({ failure: OUT_OF_MEMORY })
  const turn = sendToolTurn(rig, convId, 'edit it', { call: GENERATE_IMAGE, args: { prompt: 'make it blue', input_image: input.reference }, id: callId })
  const { assistantMessageId } = await turnMeta(turn)
  const part = await partAdded(turn, `${rig.opts.criterion} precondition ${callId}`)
  assert.ok(part.jobId, `${rig.opts.criterion}: precondition, ${callId} opened a job`)
  const end = await rig.ended(part.jobId)
  assert.equal(end.data.state, 'failed', `${rig.opts.criterion}: precondition, ${callId}'s job failed`)
  await turn.finished()
  return { replyId: assistantMessageId, partId: part.partId }
}

/** The input bytes the backend received for `jobId`. */
function inputBytesOf(rig: ChatMediaRig, jobId: string): Buffer {
  const accepted = rig.backend.accepted.find((a) => a.job.id === jobId)
  assert.ok(accepted, `the backend accepted ${jobId}`)
  assert.equal(accepted.job.mode, 'image_to_image')
  return Buffer.from(accepted.inputs.image?.bytes ?? [])
}

/** A refusal's status, category and whether it names the input image, from a JSON answer's `error` body. */
function inputRefusal(answer: { status: number; body: Record<string, unknown> | null }) {
  const error = ((answer.body ?? {}) as { error?: { category?: unknown; fields?: { field: string }[] } }).error ?? {}
  return { status: answer.status, category: error.category, namesInputImage: (error.fields ?? []).some((f) => f.field === 'input_image') }
}

/** A forced image to image send of `image` to `convId`, run to its end: its reply, its question and the attachment
 *  reference its part stored as its input. */
async function forcedImageToImage(rig: ChatMediaRig, convId: string, image: Buffer): Promise<{ replyId: string; userMessageId: string; inputRef: string }> {
  const forced = await sendForced(rig, convId, { content: '/image make it blue', images: [pngDataUrl(image)] })
  await rig.ended(forced.jobId)
  await forced.turn.finished()
  const record = await jobRecord(rig, forced.jobId)
  assert.equal(record.mode, 'image_to_image', 'precondition: the forced send made an image to image job')
  const inputRef = (await rig.messages(convId, 'assistant')).find((m) => m.id === forced.assistantMessageId)?.generationParts?.[0]?.requested.input_image
  assert.ok(typeof inputRef === 'string' && inputRef.startsWith('attachment:'), `precondition: the part stores its input as an attachment reference: ${String(inputRef)}`)
  return { replyId: forced.assistantMessageId, userMessageId: forced.userMessageId, inputRef }
}

function regenerate(rig: ChatMediaRig, convId: string, replyId: string): ChatTurn {
  return rig.continueTurn(convId, { regenerate: true, messageId: replyId })
}

describe('contract:chef-input-reference (characterisation)', () => {
  it('CHEF-C-095.1 a generate call naming an image generated earlier in the same chat submits a job with it as input', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-095.1', autoAllow: true })
    const c1 = await rig.conversation()
    const m1 = await generateInChat(rig, c1, { call: GENERATE_IMAGE, args: { prompt: 'a red fox' }, id: 'call_m1' })
    const stored = await rig.client.mediaFile(m1.mediaId)
    assert.equal(stored.status, 200, 'precondition: M1 is stored')

    const turn = sendToolTurn(rig, c1, 'edit it', { call: GENERATE_IMAGE, args: { prompt: 'make it blue', input_image: m1.reference }, id: 'call_use_m1' })
    const jobId = await partJob(turn, 'CHEF-C-095.1')
    await rig.ended(jobId)
    await turn.finished()

    const accepted = rig.backend.accepted.find((a) => a.job.id === jobId)
    assert.ok(accepted, 'the backend accepted the job')
    assert.equal(accepted.job.mode, 'image_to_image')
    assert.ok(Buffer.from(accepted.inputs.image?.bytes ?? []).equals(stored.bytes), "the job's input is M1's stored file")
  })

  it('CHEF-C-095.2 a generate call naming an image of another chat is refused invalid_input naming the input image', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-095.2', autoAllow: true })
    const c4 = await rig.conversation()
    const m2 = await generateInChat(rig, c4, { call: GENERATE_IMAGE, args: { prompt: 'a cat' }, id: 'call_m2' }, SECOND_OUTPUT)
    const c1 = await rig.conversation()
    const acceptedBefore = rig.backend.accepted.length

    const turn = await sendToolTurn(rig, c1, 'edit that', { call: GENERATE_IMAGE, args: { prompt: 'make it red', input_image: m2.reference }, id: 'call_use_m2' }).finished()

    const result = structuredResult(rig, 'call_use_m2', 'CHEF-C-095.2')
    assert.deepEqual({ status: result.status, category: result.category, fields: result.fields }, { status: 'refused', category: 'invalid_input', fields: ['input_image'] })
    assert.equal(rig.backend.accepted.length, acceptedBefore, 'no job was made')
    assert.equal(turn.named('part_added').length, 0, 'no generation part')
  })

  it('CHEF-C-095.1 a forced Regenerate submits a job whose input is the image attached earlier in the same chat', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-095.1' })
    const c1 = await rig.conversation()
    const image = fixtureBytes('input-4x4.png')
    const first = await forcedImageToImage(rig, c1, image)

    const regenerated = await acceptedForcedSend(regenerate(rig, c1, first.replyId))
    await rig.ended(regenerated.jobId)
    await regenerated.turn.finished()

    assert.ok(inputBytesOf(rig, regenerated.jobId).equals(image), "the regenerated job's input is the attached image")
  })

  it('CHEF-C-095.2 a forced Regenerate whose input image the chat no longer holds is refused invalid_input naming the input image', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-095.2' })
    const c1 = await rig.conversation()
    const first = await forcedImageToImage(rig, c1, fixtureBytes('input-4x4.png'))
    const deleted = await rig.deleteMessage(c1, first.userMessageId)
    assert.equal(deleted.status, 200, 'precondition: the message holding the attachment is deleted')
    const acceptedBefore = rig.backend.accepted.length

    const turn = await regenerate(rig, c1, first.replyId).finished()

    assert.deepEqual(inputRefusal({ status: turn.status, body: turn.json }), { status: 400, category: 'invalid_input', namesInputImage: true }, JSON.stringify(turn.json))
    assert.equal(rig.backend.accepted.length, acceptedBefore, 'no job was made')
  })

  it('CHEF-C-095.1 a part Retry of a call naming an image generated earlier in the same chat submits a job with it as input', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-095.1', autoAllow: true })
    const c1 = await rig.conversation()
    const m1 = await generateInChat(rig, c1, { call: GENERATE_IMAGE, args: { prompt: 'a red fox' }, id: 'call_m1' })
    const stored = await rig.client.mediaFile(m1.mediaId)
    assert.equal(stored.status, 200, 'precondition: M1 is stored')
    const failed = await failedToolPart(rig, c1, m1, 'call_use_m1')

    const retried = await rig.retryPart(c1, failed.replyId, failed.partId)

    assert.equal(retried.status, 200, `Retry answered ${retried.status} ${JSON.stringify(retried.body)}`)
    const jobId = String(retried.body.jobId)
    await rig.ended(jobId)
    assert.ok(inputBytesOf(rig, jobId).equals(stored.bytes), "the retried job's input is M1's stored file")
  })

  it('CHEF-C-095.2 a part Retry of a call naming an image only another chat references is refused invalid_input naming the input image', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-095.2', autoAllow: true })
    const c4 = await rig.conversation()
    const m2 = await generateInChat(rig, c4, { call: GENERATE_IMAGE, args: { prompt: 'a cat' }, id: 'call_m2' }, SECOND_OUTPUT)
    const forked = await rig.fork(c4, m2.replyId)
    assert.equal(forked.status, 201, `precondition: the fork answered ${forked.status}`)
    const f = String(forked.body.id)
    const copied = (await rig.messages(f, 'assistant')).find((m) => (m.generationParts ?? []).some((p) => p.jobId === m2.jobId))
    assert.ok(copied, 'precondition: the fork holds the reply that references M2')
    const failed = await failedToolPart(rig, f, m2, 'call_use_m2')
    assert.equal((await rig.deleteMessage(f, copied.id)).status, 200, 'precondition: the fork no longer references M2')
    assert.equal((await rig.client.mediaFile(m2.mediaId)).status, 200, 'precondition: M2 is still stored for the other chat')
    const acceptedBefore = rig.backend.accepted.length

    const retried = await rig.retryPart(f, failed.replyId, failed.partId)

    assert.deepEqual(inputRefusal(retried), { status: 400, category: 'invalid_input', namesInputImage: true }, JSON.stringify(retried.body))
    assert.equal(rig.backend.accepted.length, acceptedBefore, 'no job was made')
  })
})
