// flow:chef-retry-follow-up characterisation (CHEF-C-012.4, characterisation of MGCH-C-034): a part Retry answers
// the new job's ID and state, and when that job ends the part holds the job's end state and items. Passes on the base
// and after the change.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { jobSnapshot, onlyGenerationPart, storedMessage } from '../media/test/test-support/forced-send'
import { retriedHeld } from './test-support/retry-follow'

describe('flow:chef-retry-follow-up (characterisation)', () => {
  it('CHEF-C-012.4 a Retry answers the new job ID and state, and once the job ends the part holds its end state and items', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-012.4' })
    const { forced, conv, retriedJobId } = await retriedHeld(rig)
    assert.notEqual(retriedJobId, forced.jobId)

    rig.backend.release(retriedJobId)
    await rig.ended(retriedJobId)
    const snapshot = await jobSnapshot(rig, retriedJobId)
    const part = onlyGenerationPart(await storedMessage(rig, conv, forced.assistantMessageId))
    assert.deepEqual(
      { jobId: part.jobId, lastState: part.lastState, media: (part.mediaItems ?? []).map((m) => m.id) },
      { jobId: retriedJobId, lastState: snapshot.state, media: snapshot.media_ids },
    )
  })
})
