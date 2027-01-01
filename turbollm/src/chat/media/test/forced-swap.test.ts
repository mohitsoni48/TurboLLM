// flow:mgch-forced-during-swap (MGCH-C-055.1), daemon half, with SF-22: a forced send while the chat model is swapped
// out never waits for the model (forced-send.ts submits at once); its job joins the queue behind the jobs already
// there, and its turn sends no `waiting` frame. The card's text is the web helper's.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { jobSnapshot, sendForced } from './test-support/forced-send'
import { swapOutForJobs } from './test-support/forced-wait'

/** "Within one second the card reads queued with 2 ahead" (flow:mgch-forced-during-swap). */
const ANSWER_WITHIN_MS = 1_000

describe('flow:mgch-forced-during-swap (daemon half)', () => {
  it('MGCH-C-055.1 /image a fox during a swap answers at once with part_added; its job is queued with 2 ahead and no waiting frame is sent', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-055.1', sharesGpu: true })
    const [running] = await swapOutForJobs(rig, [{ holdBeforeStep: 1 }, {}])
    await rig.jobEvent(running, (data) => data.state === 'rendering', 'rendering')
    const conv = await rig.conversation()

    const sentAt = Date.now()
    const forced = await sendForced(rig, conv, { content: '/image a fox' })

    assert.ok(forced.partAdded.at - sentAt <= ANSWER_WITHIN_MS, `part_added came ${forced.partAdded.at - sentAt} ms after the send`)
    assert.equal(forced.partAdded.data.state, 'queued')
    const snapshot = await jobSnapshot(rig, forced.jobId)
    assert.deepEqual({ state: snapshot.state, ahead: snapshot.jobs_ahead }, { state: 'queued', ahead: 2 })
    assert.equal(forced.turn.named('waiting').length, 0, 'the forced turn does not wait for the model')
    assert.equal(rig.script.requests.length, 0, 'the model was not asked')
  })
})
