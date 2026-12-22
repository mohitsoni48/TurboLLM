// flow:mgch-fork-references (MGCH-C-082.1-.4) and flow:mgch-fork-unfinished (MGCH-C-082.5, the daemon half of
// MGCH-C-082.7, and MGCH-C-082.8), for forced replies: Fork from here copies an owning generation part as a reference
// to the same job and media items (copy-parts.ts), never copies or registers media, and the parent's last-reference
// rule deletes an item only when no chat references it. Only text still streaming refuses a fork (fork-gate.ts, R3).
// MGCH-C-082.6 (a paused tool reply) is the tool helper's; the fork's card buttons are the web helper's.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { runOrphanSweep, storedFileHash } from '../../../media/test/test-support/store-fixture'
import { ChatMediaRig, type ConversationView, type GenerationPartView } from './test-support/chat-media-rig'
import { deletionsOf, listedMediaIds, onlyMediaId, probeMedia } from './test-support/forced-branch'
import { FEATURE_DEADLINE_MS, onlyGenerationPart, sendForced, storedMessage } from './test-support/forced-send'

const STORY_OPENING = 'Once upon a time, a fox lived by a quiet river and watched the boats go by.'

/** Forks `convId` at `messageId` and returns the new chat's ID; fails unless the fork was created. */
async function forked(rig: ChatMediaRig, convId: string, messageId: string): Promise<string> {
  const answer = await rig.fork(convId, messageId)
  assert.equal(answer.status, 201, `the fork answered ${answer.status} ${JSON.stringify(answer.body)}`)
  return String(answer.body.id)
}

/** The fork's copy of the generation part: the one part of the fork's only reply that holds one. */
function copiedPart(fork: ConversationView): GenerationPartView {
  const replies = fork.messages.filter((m) => m.role === 'assistant' && (m.generationParts ?? []).length > 0)
  assert.equal(replies.length, 1, `the fork holds one reply with a generation part: ${JSON.stringify(fork.messages.map((m) => m.generationParts))}`)
  return onlyGenerationPart(replies[0])
}

async function deleted(rig: ChatMediaRig, convId: string): Promise<void> {
  const answer = await rig.deleteConversation(convId)
  assert.ok(answer.status >= 200 && answer.status < 300, `deleting chat ${convId} answered ${answer.status}`)
}

/** IDs of every chat the conversation list holds. */
async function chatIds(rig: ChatMediaRig): Promise<string[]> {
  const list = await rig.json<unknown>('GET', '/api/v1/conversations')
  const rows = Array.isArray(list.body) ? list.body : ((list.body as { conversations?: unknown[] }).conversations ?? [])
  return (rows as { id: string }[]).map((c) => c.id).sort()
}

describe('flow:mgch-fork-references', () => {
  it('MGCH-C-082.1 the fork copies the reply as a reference to the same job and media item g1 (vector mgch_copy_parts/cy-001)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-082.1' })
    const source = await rig.conversation({ title: 'chat S' })
    const forced = await sendForced(rig, source, { content: '/image a red fox' })
    const g1 = await onlyMediaId(rig, forced)

    const fork = await forked(rig, source, forced.assistantMessageId)

    const copy = copiedPart(await rig.read(fork))
    assert.deepEqual(
      { kind: copy.kind, jobId: copy.jobId, items: copy.mediaItems.map((m) => m.id) },
      { kind: 'reference', jobId: forced.jobId, items: [g1] },
    )
    assert.equal(onlyGenerationPart(await storedMessage(rig, source, forced.assistantMessageId)).kind, 'owning', "the source's part still owns its job")
  })

  it('MGCH-C-082.2 forking changes neither the item count, the stored bytes nor the files, and the store registers or copies nothing', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-082.2' })
    const source = await rig.conversation({ title: 'chat S' })
    const forced = await sendForced(rig, source, { content: '/image a red fox' })
    const g1 = await onlyMediaId(rig, forced)
    const before = await probeMedia(rig)

    const fork = await forked(rig, source, forced.assistantMessageId)

    assert.deepEqual(copiedPart(await rig.read(fork)).mediaItems.map((m) => m.id), [g1], 'precondition: the fork shows g1')
    assert.deepEqual(await probeMedia(rig), before)
  })

  it('MGCH-C-082.3 after the fork is deleted, g1 is still readable and listed in S', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-082.3' })
    const source = await rig.conversation({ title: 'chat S' })
    const forced = await sendForced(rig, source, { content: '/image a red fox' })
    const g1 = await onlyMediaId(rig, forced)
    const fork = await forked(rig, source, forced.assistantMessageId)
    assert.equal(copiedPart(await rig.read(fork)).kind, 'reference', 'precondition: the fork holds a reference')

    await deleted(rig, fork)

    const read = await rig.client.mediaRead(g1)
    assert.deepEqual({ status: read.status, deleted: read.body.deleted ?? false }, { status: 200, deleted: false })
    assert.ok((await listedMediaIds(rig)).includes(g1), 'g1 is still listed')
    assert.deepEqual(onlyGenerationPart(await storedMessage(rig, source, forced.assistantMessageId)).mediaItems.map((m) => m.id), [g1])
    assert.equal(deletionsOf(rig, g1), 0, 'the store deleted nothing')
  })

  it('MGCH-C-082.4 after the source T is deleted the fork keeps t1; deleting the fork then deletes t1 once and its file goes', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-082.4' })
    const source = await rig.conversation({ title: 'chat T' })
    const forced = await sendForced(rig, source, { content: '/image a red fox' })
    const t1 = await onlyMediaId(rig, forced)
    const bytes = (await rig.client.mediaFile(t1)).bytes
    const fork = await forked(rig, source, forced.assistantMessageId)

    await deleted(rig, source)
    assert.deepEqual(copiedPart(await rig.read(fork)).mediaItems.map((m) => m.id), [t1], 'the fork still names t1')
    const kept = await rig.client.mediaRead(t1)
    assert.deepEqual({ status: kept.status, deleted: kept.body.deleted ?? false }, { status: 200, deleted: false }, 't1 is still live')
    assert.ok((await rig.client.mediaFile(t1)).bytes.equals(bytes), "t1's bytes are kept")
    assert.ok(storedFileHash(rig.daemon, t1), "t1's file is in place")
    assert.equal(deletionsOf(rig, t1), 0, 'nothing was deleted with the source')

    await deleted(rig, fork)

    assert.equal((await rig.client.mediaRead(t1)).body.deleted, true, "t1 reads as the parent's deleted answer")
    assert.ok(!(await listedMediaIds(rig)).includes(t1), 't1 is no longer listed')
    assert.equal(deletionsOf(rig, t1), 1, 'one delete for t1')
    await runOrphanSweep(rig.daemon, 0)
    assert.equal(storedFileHash(rig.daemon, t1), null, "t1's file is gone")
  })
})

describe('flow:mgch-fork-unfinished', () => {
  it('MGCH-C-082.5 a fork of the reply to /image a red fox while its job renders is created; its copy names the job and then shows the same media item', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-082.5' })
    const source = await rig.conversation({ title: 'chat U' })
    rig.backend.next({ stepsPerPass: 8, holdBeforeStep: 2 })
    const forced = await sendForced(rig, source, { content: '/image a red fox' })
    await rig.jobEvent(forced.jobId, (data) => data.step === 2, 'rendering at step 2', FEATURE_DEADLINE_MS)

    const fork = await forked(rig, source, forced.assistantMessageId)

    const running = copiedPart(await rig.read(fork))
    assert.deepEqual({ kind: running.kind, jobId: running.jobId, lastState: running.lastState }, { kind: 'reference', jobId: forced.jobId, lastState: 'rendering' })
    rig.backend.release(forced.jobId)
    const u1 = await onlyMediaId(rig, forced)
    const done = copiedPart(await rig.read(fork))
    assert.deepEqual({ lastState: done.lastState, items: done.mediaItems.map((m) => m.id) }, { lastState: 'done', items: [u1] })
  })

  it("MGCH-C-082.7 Retry on the fork's copied card is refused and creates no job, while Retry on the source's card is accepted", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-082.7' })
    const source = await rig.conversation({ title: 'chat V' })
    rig.backend.next({ failure: 'out of memory' })
    const forced = await sendForced(rig, source, { content: '/image a red fox' })
    await rig.ended(forced.jobId)
    await forced.turn.finished()
    const fork = await forked(rig, source, forced.assistantMessageId)
    const forkView = await rig.read(fork)
    const copy = copiedPart(forkView)
    const copyReply = forkView.messages.find((m) => (m.generationParts ?? []).some((p) => p.partId === copy.partId))
    assert.ok(copyReply, 'precondition: the fork holds the copied reply')

    const refused = await rig.retryPart(fork, copyReply.id, copy.partId)

    assert.ok(refused.status >= 400 && refused.status < 500, `Retry on a reference is refused: ${refused.status} ${JSON.stringify(refused.body)}`)
    assert.equal(rig.backend.accepted.length, 1, 'no job was created')
    const accepted = await rig.retryPart(source, forced.assistantMessageId, forced.partId)
    assert.equal(accepted.status, 200, `contrast: Retry on the source's own card is accepted: ${JSON.stringify(accepted.body)}`)
  })

  it('MGCH-C-082.8 characterisation: a fork of a reply still streaming text is refused generation_in_flight and creates no chat; once ended it succeeds (fg-003, fg-005)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-082.8' })
    const story = await rig.conversation({ title: 'chat X' })
    // The opening is long enough that the parser releases it (it holds back an opening that could be a copied
    // interruption note), so the reply is visibly streaming text while it is held.
    rig.script.next({ text: STORY_OPENING }, { text: ' The end.', hold: true })
    const turn = rig.send(story, { content: 'tell me a story' })
    await turn.waitFor((f) => f.event === 'delta' && String(f.data.delta).includes('Once upon'), 'the reply streams "Once upon"')
    const replyId = String((await turn.waitForEvent('meta')).data.assistantMessageId)
    const chatsBefore = await chatIds(rig)

    const refused = await rig.fork(story, replyId)

    assert.equal(refused.status, 409)
    assert.equal((refused.body.error as { code?: string } | undefined)?.code, 'generation_in_flight')
    assert.deepEqual(await chatIds(rig), chatsBefore, 'no chat was created')
    rig.script.releaseHeld()
    await turn.finished()
    await forked(rig, story, replyId)
  })
})
