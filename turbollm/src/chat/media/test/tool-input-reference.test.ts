// contract:mgch-input-reference (MGCH-C-006.1, .2, .3, .5 and the negatives) and contract:mgch-model-context
// (MGCH-C-006.4): which `input_image` references a generate call may name, and how generated items are named to the
// model in later turns.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixtureBytes } from '../../../media/test/test-support/vectors'
import { ChatMediaRig } from './test-support/chat-media-rig'
import {
  attachInputImage,
  GENERATE_IMAGE,
  GENERATE_VIDEO,
  generateInChat,
  partJob,
  sendToolTurn,
  structuredResult,
  videoRender,
} from './test-support/tool-flow'

const SECOND_OUTPUT = { outputs: [{ name: 'ComfyUI_00002_.png', declaredType: 'image/png', bytes: fixtureBytes('output-second.png') }] }

/** A generate_image call naming `reference` as its input; returns the input bytes the backend received for its job. */
async function inputBytesOfCall(rig: ChatMediaRig, convId: string, reference: string, callId: string, criterion: string): Promise<Buffer> {
  const turn = sendToolTurn(rig, convId, 'use it', { call: GENERATE_IMAGE, args: { prompt: 'x', input_image: reference }, id: callId })
  const jobId = await partJob(turn, criterion)
  await rig.ended(jobId)
  await turn.finished()
  const accepted = rig.backend.accepted.find((a) => a.job.id === jobId)
  assert.ok(accepted, `${criterion}: the backend accepted ${jobId}`)
  assert.equal(accepted.job.mode, 'image_to_image', `${criterion}: the job edits the input`)
  const bytes = accepted.inputs.image?.bytes
  assert.ok(bytes, `${criterion}: the backend received an input image`)
  return Buffer.from(bytes)
}

/** A generate_image call naming `reference`, asserted refused `invalid_input` on `input_image` with no job. */
async function assertInputRefused(rig: ChatMediaRig, convId: string, reference: string, callId: string, criterion: string): Promise<void> {
  const acceptedBefore = rig.backend.accepted.length
  const turn = await sendToolTurn(rig, convId, 'use it', { call: GENERATE_IMAGE, args: { prompt: 'x', input_image: reference }, id: callId }).finished()
  const result = structuredResult(rig, callId, criterion)
  assert.deepEqual({ status: result.status, category: result.category, fields: result.fields }, { status: 'refused', category: 'invalid_input', fields: ['input_image'] }, `${criterion}: ${reference} is refused on the input image`)
  assert.equal(rig.backend.accepted.length, acceptedBefore, `${criterion}: no job for ${reference}`)
  assert.equal(turn.named('part_added').length, 0, `${criterion}: no generation part for ${reference}`)
}

async function fileOf(rig: ChatMediaRig, mediaId: string): Promise<Buffer> {
  const file = await rig.client.mediaFile(mediaId)
  assert.equal(file.status, 200, `${rig.opts.criterion}: reading media ${mediaId} answered ${file.status}`)
  return file.bytes
}

test('MGCH-C-006.1 an input_image naming an image attached earlier in the chat submits a job whose input bytes are the attached file', async (t) => {
  const criterion = 'MGCH-C-006.1'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const a = await rig.conversation()
  const a1 = await attachInputImage(rig, a)
  const bytes = await inputBytesOfCall(rig, a, a1, 'call_a1', criterion)
  assert.ok(bytes.equals(fixtureBytes('input-4x4.png')), `${criterion}: the input bytes are input-4x4.png`)
})

test('MGCH-C-006.2 an input_image naming an image generated in the same chat submits a job whose input bytes are the generated file', async (t) => {
  const criterion = 'MGCH-C-006.2'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const a = await rig.conversation()
  const g1 = await generateInChat(rig, a, { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_g1' })
  const bytes = await inputBytesOfCall(rig, a, g1.reference, 'call_use_g1', criterion)
  assert.ok(bytes.equals(await fileOf(rig, g1.mediaId)), `${criterion}: the input bytes are g1's stored file`)
})

test('MGCH-C-006.3 an input_image naming an image generated in another chat is refused invalid_input on the input image, with no job', async (t) => {
  const criterion = 'MGCH-C-006.3'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const b = await rig.conversation()
  const g2 = await generateInChat(rig, b, { call: GENERATE_IMAGE, args: { prompt: 'cat' }, id: 'call_g2' }, SECOND_OUTPUT)
  const a = await rig.conversation()
  await assertInputRefused(rig, a, g2.reference, 'call_use_g2', criterion)
})

test('MGCH-C-006.5 in a chat forked after a generated image, an input_image naming that image submits a job with the same input bytes', async (t) => {
  const criterion = 'MGCH-C-006.5'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const a = await rig.conversation()
  const g1 = await generateInChat(rig, a, { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_g1' })
  const fork = await rig.fork(a, g1.replyId)
  assert.equal(fork.status, 201, `${criterion}: precondition, the fork answered ${fork.status} ${JSON.stringify(fork.body)}`)
  const f = String(fork.body.id)
  const bytes = await inputBytesOfCall(rig, f, g1.reference, 'call_use_g1_in_fork', criterion)
  assert.ok(bytes.equals(await fileOf(rig, g1.mediaId)), `${criterion}: the input bytes are g1's stored file`)
})

test('MGCH-C-006.3 negatives: an input_image naming a generated video, a deleted item or nothing is refused invalid_input on the input image', async (t) => {
  const criterion = 'MGCH-C-006.3 negatives'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const a = await rig.conversation()
  const v1 = await generateInChat(rig, a, { call: GENERATE_VIDEO, args: { prompt: 'waves' }, id: 'call_v1' }, videoRender())
  const gone = await generateInChat(rig, a, { call: GENERATE_IMAGE, args: { prompt: 'gone' }, id: 'call_gone' })
  const removed = await rig.deleteMessage(a, gone.replyId)
  assert.ok(removed.status < 300, `${criterion}: precondition, deleting the reply answered ${removed.status}`)
  const read = await rig.client.mediaRead(gone.mediaId)
  assert.ok(read.status === 404 || read.body.deleted === true, `${criterion}: precondition, the item went with its last reference (${read.status})`)

  await assertInputRefused(rig, a, v1.reference, 'call_use_video', `${criterion} video`)
  await assertInputRefused(rig, a, gone.reference, 'call_use_deleted', `${criterion} deleted`)
  await assertInputRefused(rig, a, 'media:no-such-item', 'call_use_nothing', `${criterion} nothing`)
})

test('MGCH-C-006.4 a later turn names the generated item by its reference with its mode and prompt, and sends no image part and none of its bytes', async (t) => {
  const criterion = 'MGCH-C-006.4'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const a = await rig.conversation()
  const fox = await generateInChat(rig, a, { call: GENERATE_IMAGE, args: { prompt: 'a red fox' }, id: 'call_fox' })
  const before = rig.script.requests.length
  await rig.send(a, { content: 'make it blue' }).finished()
  await rig.script.waitForRequests(before + 1)
  const request = rig.script.requests[before]

  const texts = request.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
  const note = texts.find((text) => text.includes(fox.reference) && text.includes('text_to_image') && text.includes('a red fox'))
  assert.ok(note, `${criterion}: one message names ${fox.reference} with the mode text_to_image and the prompt "a red fox"`)
  assert.equal(request.images.length, 0, `${criterion}: the request carries no image part`)
  const file = await fileOf(rig, fox.mediaId)
  assert.ok(!Buffer.from(request.raw, 'utf8').includes(file), `${criterion}: the request holds no raw bytes of the generated file`)
  assert.ok(!request.raw.includes(file.toString('base64')), `${criterion}: the request holds no base64 of the generated file`)
})
