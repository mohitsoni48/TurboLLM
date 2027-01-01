// contract:mgch-forced-send-request-key (MGCH-C-016.2) and the daemon half of flow:mgch-generate-once (MGCH-C-016.1):
// a forced send carrying a request key the chat has already processed returns the stored user message, reply and job
// instead of creating them again (forced-send.ts replay over the parent's job request key). SF-25: the chat namespaces
// the key per chat (`chat:<conversation>:<client key>`), so the same client key in two chats makes two jobs.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { ChatTurn } from './test-support/chat-turn'
import { acceptedForcedSend, announcedJobIds, FEATURE_DEADLINE_MS, forcedRequestKey, jobRecord, sendForced } from './test-support/forced-send'

/** The gap between the two sends of a double activation (flow:mgch-generate-once, `intervalMs: 50`). */
const DOUBLE_TAP_GAP_MS = 50

describe('contract:mgch-forced-send-request-key', () => {
  it('MGCH-C-016.2 a resend with key k1 after a dropped answer returns the same user message, reply and job; one of each is stored', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-016.2' })
    const conv = await rig.conversation()
    const dropped = new AbortController()
    const firstTurn = ChatTurn.post(rig.origin, `/api/v1/conversations/${conv}/messages`, { content: '/image fox', requestKey: 'k1' }, { signal: dropped.signal })
    const first = await acceptedForcedSend(firstTurn)
    dropped.abort()
    await firstTurn.ended
    await rig.ended(first.jobId)

    const second = await sendForced(rig, conv, { content: '/image fox', requestKey: 'k1' })

    assert.deepEqual(
      { user: second.userMessageId, reply: second.assistantMessageId, job: second.jobId },
      { user: first.userMessageId, reply: first.assistantMessageId, job: first.jobId },
      'the resend answers with the stored triple',
    )
    const messages = await rig.messages(conv)
    assert.deepEqual(
      messages.map((m) => m.role),
      ['user', 'assistant'],
      'the chat holds one user message and one reply',
    )
    assert.equal(rig.backend.accepted.length, 1, 'the backend received one job')
    assert.deepEqual(announcedJobIds(rig), [first.jobId], 'the parent announced one job')
    assert.equal((await jobRecord(rig, first.jobId)).request_key, forcedRequestKey(conv, 'k1'), 'the job request key is the chat-namespaced client key (SF-25)')
  })

  it('MGCH-C-016.2 two concurrent sends with key k2 make one job and one reply', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-016.2 concurrent' })
    const conv = await rig.conversation()

    const turns = [rig.send(conv, { content: '/image fox', requestKey: 'k2' }), rig.send(conv, { content: '/image fox', requestKey: 'k2' })]
    await Promise.all(turns.map((turn) => turn.finished()))

    const opened = turns.flatMap((turn) => turn.named('part_added').map((f) => f.data.jobId))
    assert.ok(opened.length >= 1, `at least one answer opened the part: ${JSON.stringify(turns.map((turn) => turn.json ?? turn.frames.map((f) => f.event)))}`)
    assert.equal(new Set(opened).size, 1, 'every answer names the same job')
    assert.equal(rig.backend.accepted.length, 1, 'one job reached the backend')
    assert.deepEqual(
      (await rig.messages(conv)).map((m) => m.role),
      ['user', 'assistant'],
      'one user message and one reply',
    )
  })

  it('MGCH-C-016.2 negative: a send with a new key k3 after k1 creates a second job and a second reply', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-016.2 negative' })
    const conv = await rig.conversation()
    const first = await sendForced(rig, conv, { content: '/image fox', requestKey: 'k1' })
    await first.turn.finished()

    const third = await sendForced(rig, conv, { content: '/image fox', requestKey: 'k3' })
    await third.turn.finished()

    assert.notEqual(third.jobId, first.jobId)
    assert.notEqual(third.assistantMessageId, first.assistantMessageId)
    assert.equal(rig.backend.accepted.length, 2, 'two jobs reached the backend')
    assert.equal((await rig.messages(conv)).length, 4, 'two questions and two replies')
  })

  it('MGCH-C-016.2 (SF-25) the same client key in two chats makes two jobs, each keyed by its own chat', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-016.2 (SF-25)' })
    const chatA = await rig.conversation({ title: 'chat A' })
    const chatB = await rig.conversation({ title: 'chat B' })

    const inA = await sendForced(rig, chatA, { content: '/image fox', requestKey: 'shared' })
    const inB = await sendForced(rig, chatB, { content: '/image fox', requestKey: 'shared' })
    await rig.ended(inA.jobId)
    await rig.ended(inB.jobId)

    assert.notEqual(inB.jobId, inA.jobId, "chat B's send is not a replay of chat A's")
    assert.equal(rig.backend.accepted.length, 2)
    assert.equal((await jobRecord(rig, inA.jobId)).request_key, forcedRequestKey(chatA, 'shared'))
    assert.equal((await jobRecord(rig, inB.jobId)).request_key, forcedRequestKey(chatB, 'shared'))
  })
})

describe('flow:mgch-generate-once (daemon half)', () => {
  it('MGCH-C-016.1 two sends with the same request key 50 ms apart make exactly one job and one reply', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-016.1' })
    const conv = await rig.conversation()
    rig.backend.next({ holdBeforeStep: 0 })

    const first = rig.send(conv, { content: '/image fox', requestKey: 'panel-1' })
    await new Promise((resolve) => setTimeout(resolve, DOUBLE_TAP_GAP_MS))
    const second = rig.send(conv, { content: '/image fox', requestKey: 'panel-1' })
    const accepted = await acceptedForcedSend(first)
    await rig.waitForAccepted(1, FEATURE_DEADLINE_MS)
    await second.opened
    rig.backend.release(accepted.jobId)
    await Promise.all([first.finished(), second.finished()])

    assert.equal(rig.backend.accepted.length, 1, 'exactly one job')
    assert.deepEqual(announcedJobIds(rig), [accepted.jobId])
    assert.deepEqual(
      (await rig.messages(conv)).map((m) => m.role),
      ['user', 'assistant'],
      'one user message and one reply',
    )
    const secondJobs = second.named('part_added').map((f) => f.data.jobId)
    assert.ok(secondJobs.every((id) => id === accepted.jobId), `the second answer names no other job: ${JSON.stringify(second.json ?? secondJobs)}`)
  })
})
