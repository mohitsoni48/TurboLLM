// contract:mgch-forced-refusals (MGCH-C-023.1, MGCH-C-023.2): a forced send the daemon refuses is answered with the
// parent's failure body before anything is stored (forced-send.ts checks the credential and validates the request
// before the user message and reply are written); the chat and the queue are unchanged.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { assertPermissionDenied } from '../../../media/test/test-support/store-credentials'
import { fixtureBytes } from '../../../media/test/test-support/vectors'
import { ChatMediaRig, REMOTE_CHAT_GRANT, REMOTE_MEDIA_GRANT } from './test-support/chat-media-rig'
import type { ChatTurn } from './test-support/chat-turn'
import { chatFixtureBytes } from './test-support/chat-vectors'
import { pngDataUrl, sendForced } from './test-support/forced-send'

interface FieldFailure {
  field: string
  rule?: string
  reason?: string
}

/** The refusal body of a send answered before its stream (`{ error: { code, category, reason, fields? } }`). */
function refusalOf(turn: ChatTurn): { status: number; category: unknown; fields: FieldFailure[] } {
  const error = (turn.json?.error ?? {}) as { category?: unknown; fields?: FieldFailure[] }
  return { status: turn.status, category: error.category, fields: error.fields ?? [] }
}

/** What a refused send must leave unchanged: the chat's messages and the parent's jobs. */
async function chatAndQueue(rig: ChatMediaRig, convId: string) {
  const chat = await rig.read(convId)
  return { messages: chat.messages.map((m) => ({ id: m.id, role: m.role, content: m.content })), jobs: await rig.jobIds(), accepted: rig.backend.accepted.length }
}

/** Asserts `turn` was refused `invalid_input` naming `field`, before any stream. */
async function assertInvalidInput(turn: ChatTurn, field: string, what: string): Promise<void> {
  await turn.finished()
  const refusal = refusalOf(turn)
  assert.deepEqual(
    { status: refusal.status, category: refusal.category, names: refusal.fields.some((f) => f.field === field) },
    { status: 400, category: 'invalid_input', names: true },
    `${what} is refused invalid_input naming ${field}: ${JSON.stringify(turn.json ?? turn.frames.map((f) => f.event))}`,
  )
}

describe('contract:mgch-forced-refusals', () => {
  it('MGCH-C-023.1 a remote credential without media:generate sending output image is refused permission_denied; chat and queue unchanged', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-023.1' })
    const conv = await rig.conversation()
    const before = await chatAndQueue(rig, conv)
    const remote = rig.remote(REMOTE_CHAT_GRANT)

    const turn = await rig.send(conv, { content: 'fox', output: 'image' }, { caller: remote }).finished()

    assertPermissionDenied({ status: turn.status, body: turn.json ?? {} }, 'media:generate', 'a forced send without media:generate')
    assert.deepEqual(await chatAndQueue(rig, conv), before, 'nothing was stored and no job was queued')
    assert.equal(rig.script.requests.length, 0, 'the model was not asked either')
  })

  it('MGCH-C-023.1 contrast: the same send from a remote credential holding media:generate submits the job', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-023.1 contrast' })
    const conv = await rig.conversation()
    const remote = rig.remote(REMOTE_MEDIA_GRANT)

    const forced = await sendForced(rig, conv, { content: 'fox', output: 'image' }, { caller: remote })
    await rig.ended(forced.jobId)

    assert.equal(rig.backend.accepted.length, 1)
  })

  it('MGCH-C-023.2 an empty prompt with output image is refused invalid_input naming prompt and stores nothing', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-023.2' })
    const conv = await rig.conversation()
    const before = await chatAndQueue(rig, conv)

    await assertInvalidInput(rig.send(conv, { content: '', output: 'image' }), 'prompt', 'output image with no text')
    await assertInvalidInput(rig.send(conv, { content: '/image', output: 'auto' }), 'prompt', 'a bare /image (vector mgch_send_route/sr-008)')

    assert.deepEqual(await chatAndQueue(rig, conv), before, 'nothing was stored and no job was queued')
    assert.equal(rig.script.requests.length, 0, 'the model was not asked')
  })

  it('MGCH-C-023.2 boundary: /image a fox with two images is refused invalid_input naming input_image and stores nothing (sr-009)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-023.2 boundary' })
    const conv = await rig.conversation()
    const before = await chatAndQueue(rig, conv)
    const images = [pngDataUrl(fixtureBytes('input-4x4.png')), pngDataUrl(chatFixtureBytes('input-second.png'))]

    await assertInvalidInput(rig.send(conv, { content: '/image a fox', images }), 'input_image', 'a forced send with two images')

    assert.deepEqual(await chatAndQueue(rig, conv), before, 'nothing was stored and no job was queued')
    assert.equal(rig.script.requests.length, 0, 'the model was not asked')
  })
})
