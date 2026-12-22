// flow:mgch-setup-card (MGCH-C-040.1, MGCH-C-040.4, MGCH-C-040.5), daemon half: a forced send the backend cannot take
// for a setup reason stores its reply with a part that names no job and carries the refusal (forced-send.ts,
// setup-card.ts); Retry after the address is set submits the job into the same part; a silent address fails the job
// backend_unreachable. The card, its text and the Settings link (MGCH-C-040.2) are the web helper's; the tool call's
// refused result (MGCH-C-040.3) is the tool helper's.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { freeLoopbackPort } from '../../../media/test/test-support/autostart-launcher'
import { ComfyStub } from '../../../media/test/test-support/comfy-stub'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { chatText } from './test-support/chat-vectors'
import { FEATURE_DEADLINE_MS, onlyGenerationPart, sendForced, storedMessage } from './test-support/forced-send'

/** How long the parent takes to give up on a silent ComfyUI address (it fails at once on a closed loopback port). */
const UNREACHABLE_DEADLINE_MS = 30_000

/** Sends `/image a fox` to a chat whose backend has no address, and returns the reply's stored setup part. */
async function setupRefusedSend(rig: ChatMediaRig, conv: string) {
  const turn = await rig.send(conv, { content: '/image a fox' }).finished()
  const meta = await turn.waitForEvent('meta', FEATURE_DEADLINE_MS)
  const reply = await storedMessage(rig, conv, String(meta.data.assistantMessageId))
  return { turn, reply, part: onlyGenerationPart(reply) }
}

describe('flow:mgch-setup-card (daemon half)', () => {
  it('MGCH-C-040.1 with no ComfyUI address, /image a fox stores a reply with one part naming no job and the not_configured refusal; no job exists', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-040.1', backend: 'comfyui', comfyUrl: '' })
    const conv = await rig.conversation()

    const { turn, reply, part } = await setupRefusedSend(rig, conv)

    assert.deepEqual(
      { jobId: part.jobId, category: part.refusal?.category, reason: part.refusal?.reason },
      { jobId: null, category: 'not_configured', reason: chatText('mgen.error.not_configured') },
    )
    const added = turn.named('part_added')
    assert.deepEqual(
      added.map((f) => ({ jobId: f.data.jobId, category: (f.data.refusal as { category?: string } | undefined)?.category })),
      [{ jobId: null, category: 'not_configured' }],
      'the stream announced the setup part',
    )
    const question = (await rig.messages(conv, 'user')).at(-1)
    assert.equal(question?.content, '/image a fox', 'the user message is stored')
    assert.equal(reply.content, '', 'the reply holds no text')
    assert.deepEqual(await rig.jobIds(), [], 'no job exists')
    assert.equal(rig.log.named('mgen.job').length, 0, 'no job was announced')
    assert.equal(rig.script.requests.length, 0, 'the model was not asked')
  })

  it('MGCH-C-040.4 after the ComfyUI address is set, Retry on the setup part submits a job and the same part names it', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-040.4', backend: 'comfyui', comfyUrl: '' })
    const stub = await new ComfyStub().start()
    t.after(() => stub.stop())
    const conv = await rig.conversation()
    const { reply, part } = await setupRefusedSend(rig, conv)
    assert.equal(part.jobId, null, 'precondition: the setup part names no job')

    const saved = await rig.patchSettings({ comfyui: { url: stub.url } })
    assert.equal(saved.status, 200, `the address was saved: ${JSON.stringify(saved.body)}`)
    const retry = await rig.retryPart(conv, reply.id, part.partId)

    assert.equal(retry.status, 200, `Retry answered ${retry.status} ${JSON.stringify(retry.body)}`)
    const jobId = String(retry.body.jobId)
    await stub.waitForPrompts(1, FEATURE_DEADLINE_MS)
    const after = onlyGenerationPart(await storedMessage(rig, conv, reply.id))
    assert.deepEqual({ partId: after.partId, jobId: after.jobId }, { partId: part.partId, jobId })
    assert.equal((await rig.client.status(jobId)).status, 200, 'the parent knows the job')
    await rig.ended(jobId)
  })

  it('MGCH-C-040.5 with a silent ComfyUI address, the forced job fails backend_unreachable and its part says so', async (t) => {
    const silent = `http://127.0.0.1:${await freeLoopbackPort()}`
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-040.5', backend: 'comfyui', comfyUrl: silent })
    const conv = await rig.conversation()

    const forced = await sendForced(rig, conv, { content: '/image another fox' })
    await rig.ended(forced.jobId, UNREACHABLE_DEADLINE_MS)
    await forced.turn.finished()

    const done = forced.turn.named('part_done')
    assert.deepEqual(
      done.map((f) => ({ state: f.data.state, category: f.data.category, reason: f.data.reason })),
      [{ state: 'failed', category: 'backend_unreachable', reason: chatText('mgen.error.backend_unreachable') }],
    )
    const part = onlyGenerationPart(await storedMessage(rig, conv, forced.assistantMessageId))
    assert.deepEqual({ jobId: part.jobId, lastState: part.lastState }, { jobId: forced.jobId, lastState: 'failed' })
  })

  it('MGCH-C-040.5 negative: a backend_failed job ends its part failed with category backend_failed, not a setup category (sc-007)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-040.5 negative' })
    const conv = await rig.conversation()
    rig.backend.next({ failure: 'out of memory' })

    const forced = await sendForced(rig, conv, { content: '/image another fox' })
    await rig.ended(forced.jobId)
    await forced.turn.finished()

    const done = forced.turn.named('part_done')
    assert.deepEqual(
      done.map((f) => ({ state: f.data.state, category: f.data.category })),
      [{ state: 'failed', category: 'backend_failed' }],
    )
    const part = onlyGenerationPart(await storedMessage(rig, conv, forced.assistantMessageId))
    assert.equal(part.refusal ?? null, null, 'a backend failure is no setup refusal')
  })
})
