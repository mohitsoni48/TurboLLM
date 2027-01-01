// contract:chef-held-chat-refusals over HTTP, the compaction half (CHEF-C-050.2, CHEF-C-105): a send to a chat whose
// slot a manual compaction holds is refused 409 compaction_in_progress and stores nothing. Characterisation: passes on
// the base (inflightRefusal reads the tagged holder) and after the one-step claim answers the holder.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { COMPACTING_MESSAGE, compactableChat, heldCompaction, messageCount, refusalOf } from './test-support/chef-chat'

describe('contract:chef-held-chat-refusals, compaction (characterisation)', () => {
  it('CHEF-C-050.2 a send during a manual compaction answers 409 compaction_in_progress and the chat gains no message', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-050.2' })
    const conv = await compactableChat(rig)
    const compaction = await heldCompaction(rig, conv)
    const before = await messageCount(rig, conv)

    const refused = await refusalOf(rig.send(conv, { content: 'third' }))

    assert.deepEqual(refused, { status: 409, error: { code: 'compaction_in_progress', message: COMPACTING_MESSAGE } })
    assert.equal(await messageCount(rig, conv), before, 'the chat gains no message')
    await compaction.release()
    assert.equal((await compaction.answered).status, 200, 'the held compaction then ends as a compaction')
  })
})
