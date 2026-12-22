// flow:mgch-card-retry (MGCH-C-034.1-.3) and flow:mgch-card-failures (MGCH-C-035.2), daemon half: the card's Retry
// is the new route `POST .../messages/:msgId/parts/:partId/retry` (chat-media-routes.ts, resubmit.ts). It submits the
// part's requested fields again with the same origin, the same part names the new job, and the model is not resumed.
// The card's buttons and their visibility (MGCH-C-034.4) are the web helper's.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { eventually } from '../../../media/test/test-support/gpu-rig'
import { crashImageOf, rebootOnDataDir } from '../../../media/test/test-support/progress-restart'
import { TestBackend } from '../../../media/test/test-support/test-backend'
import { ChatMediaRig, type ConversationView } from './test-support/chat-media-rig'
import { FEATURE_DEADLINE_MS, jobRecord, onlyGenerationPart, sendForced, storedMessage } from './test-support/forced-send'

const OUT_OF_MEMORY = 'out of memory'
/** After the retried job ended (the positive checkpoint), how long a model request resuming the ended reply is
 *  watched for. The resume, if any, would follow the job end at once; a second is ample on the test backend. */
const NO_RESUME_WINDOW_MS = 1_000

/** The new job ID a Retry answered with. */
function retriedJobId(answer: { status: number; body: Record<string, unknown> }): string {
  assert.equal(answer.status, 200, `Retry answered ${answer.status} ${JSON.stringify(answer.body)}`)
  assert.equal(typeof answer.body.jobId, 'string', `Retry names the new job: ${JSON.stringify(answer.body)}`)
  return answer.body.jobId as string
}

describe('flow:mgch-card-retry (daemon half)', () => {
  it('MGCH-C-034.1 Retry of a failed forced job (seed 42, steps 20) submits a new job with the same requested fields, workflow and origin', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-034.1' })
    const conv = await rig.conversation()
    rig.backend.next({ failure: OUT_OF_MEMORY })
    const forced = await sendForced(rig, conv, { content: 'fox', output: 'image', seed: 42, steps: 20 })
    await rig.ended(forced.jobId)
    await forced.turn.finished()
    const failed = await jobRecord(rig, forced.jobId)
    assert.equal(failed.state, 'failed', 'precondition: the first job failed')

    const retried = retriedJobId(await rig.retryPart(conv, forced.assistantMessageId, forced.partId))
    await rig.ended(retried)

    assert.notEqual(retried, forced.jobId, 'Retry submitted a new job')
    const record = await jobRecord(rig, retried)
    assert.deepEqual(
      { mode: record.mode, requested: record.requested, workflow: record.workflow, origin: record.origin },
      { mode: failed.mode, requested: failed.requested, workflow: failed.workflow, origin: failed.origin },
    )
    assert.deepEqual({ seed: record.requested.seed, steps: record.requested.steps }, { seed: 42, steps: 20 })
    assert.equal(rig.backend.accepted.length, 2, 'one more job reached the backend')
    assert.equal(rig.script.requests.length, 0, 'the model was not asked')
  })

  it('MGCH-C-034.2 after Retry the same generation part names the new job and the reply holds as many parts as before', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-034.2' })
    const conv = await rig.conversation()
    rig.backend.next({ failure: OUT_OF_MEMORY })
    const forced = await sendForced(rig, conv, { content: 'fox', output: 'image' })
    await rig.ended(forced.jobId)
    await forced.turn.finished()
    const before = await storedMessage(rig, conv, forced.assistantMessageId)
    assert.equal(onlyGenerationPart(before).lastState, 'failed', 'precondition: the part shows the failure')

    rig.backend.next({ holdBeforeStep: 2 })
    const retried = retriedJobId(await rig.retryPart(conv, forced.assistantMessageId, forced.partId))
    await rig.jobEvent(retried, (data) => data.step === 2, 'at step 2', FEATURE_DEADLINE_MS)

    const during = await storedMessage(rig, conv, forced.assistantMessageId)
    const part = onlyGenerationPart(during)
    assert.deepEqual({ partId: part.partId, jobId: part.jobId, lastState: part.lastState }, { partId: forced.partId, jobId: retried, lastState: 'rendering' })
    assert.equal((during.parts ?? []).length, (before.parts ?? []).length, 'the reply holds the same number of parts')
    rig.backend.release(retried)
    await rig.ended(retried)
    const after = await storedMessage(rig, conv, forced.assistantMessageId)
    assert.deepEqual({ jobId: onlyGenerationPart(after).jobId, lastState: onlyGenerationPart(after).lastState }, { jobId: retried, lastState: 'done' })
    assert.equal((after.parts ?? []).filter((p) => p.type === 'image').length, 1, 'the done job shows its image in place of the card')
  })

  it('MGCH-C-034.3 Retry of a tool-triggered card whose reply ended asks the model nothing and adds no text to the reply', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-034.3', autoAllow: true })
    const conv = await rig.conversation()
    rig.script.next({ call: 'generate_image', args: { prompt: 'fox' } })
    rig.script.next({ text: 'Done.' })
    rig.backend.next({ failure: OUT_OF_MEMORY })
    const turn = await rig.send(conv, { content: 'draw a fox' }).finished()
    const replyId = String((await turn.waitForEvent('meta')).data.assistantMessageId)
    const ended = await storedMessage(rig, conv, replyId)
    const card = onlyGenerationPart(ended)
    assert.equal(card.origin, 'tool', 'precondition: the card came from the tool call')
    const requestsBefore = rig.script.requests.length

    const retried = retriedJobId(await rig.retryPart(conv, replyId, card.partId))
    await rig.ended(retried)
    // Negative after the positive checkpoint (the retried job ended): a resumed model would be asked right away.
    await delay(NO_RESUME_WINDOW_MS)

    assert.equal(rig.script.requests.length, requestsBefore, 'the model received no request after Retry')
    const after = await storedMessage(rig, conv, replyId)
    assert.equal(after.content, ended.content, 'the reply gained no text')
    assert.deepEqual(
      (after.parts ?? []).filter((p) => p.type === 'text'),
      (ended.parts ?? []).filter((p) => p.type === 'text'),
      'the reply holds the same text parts',
    )
    assert.equal(onlyGenerationPart(after).jobId, retried, 'the card names the retried job')
  })
})

describe('flow:mgch-card-failures (daemon half)', () => {
  it('MGCH-C-035.2 after a hard kill while rendering at step 10, the part reads interrupted and Retry submits a new job', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-035.2' })
    const conv = await rig.conversation()
    rig.backend.next({ stepsPerPass: 20, holdBeforeStep: 10 })
    const forced = await sendForced(rig, conv, { content: 'fox', output: 'image' })
    await rig.jobEvent(forced.jobId, (data) => data.step === 10, 'at step 10', FEATURE_DEADLINE_MS)

    const killedImage = crashImageOf(rig.daemon.dataDir)
    const backend = new TestBackend()
    const restarted = await rebootOnDataDir(killedImage, { backends: { test: backend } })
    t.after(() => restarted.stop())
    const read = async (): Promise<ConversationView> => {
      const res = await fetch(`${restarted.origin}/api/v1/conversations/${conv}`)
      assert.equal(res.status, 200, `the restarted daemon reads the chat: ${res.status}`)
      return (await res.json()) as ConversationView
    }

    const reply = (await read()).messages.find((m) => m.id === forced.assistantMessageId)
    assert.ok(reply, 'the forced reply survived the restart')
    const part = onlyGenerationPart(reply)
    assert.deepEqual({ jobId: part.jobId, lastState: part.lastState }, { jobId: forced.jobId, lastState: 'interrupted' })
    const retry = await fetch(`${restarted.origin}/api/v1/conversations/${conv}/messages/${forced.assistantMessageId}/parts/${forced.partId}/retry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    const retried = retriedJobId({ status: retry.status, body: (await retry.json()) as Record<string, unknown> })
    await eventually(() => backend.accepted.length === 1, 'the restarted backend received the retried job', FEATURE_DEADLINE_MS)
    assert.equal(backend.accepted[0].job.id, retried)
    rig.backend.release(forced.jobId)
  })
})
