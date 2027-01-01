// flow:chef-claims (RP-36, RP-38, CHEF-C-051, CHEF-C-053, CHEF-C-054, CHEF-C-105): the chat slot is claimed in one
// step that takes it or answers its holder, whatever waits happen before the claim; the forced-send registry runs at
// most one fresh send per request key and is the daemon's (no module-level registry); a forced Regenerate or Save &
// Resend holds the chat while it submits (CHEF-PLAN-SB-3). The base forced Regenerate reads the slot, waits on the
// parent's intake and writes, and the base registry lets every waiter run once the first send is refused.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { ChatTurns } from '../chat-turns'
import { fixtureBytes } from '../../media/test/test-support/vectors'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import type { ChatTurn } from '../media/test/test-support/chat-turn'
import { pngDataUrl } from '../media/test/test-support/forced-send'
import { finishedForcedReply, heldReply, refusalOf } from './test-support/chef-chat'
import { holdIntake } from './test-support/intake-hold'

const IMAGE = () => pngDataUrl(fixtureBytes('input-4x4.png'))

async function statuses(turns: ChatTurn[]): Promise<number[]> {
  await Promise.all(turns.map((turn) => turn.finished().catch(() => undefined)))
  return turns.map((turn) => turn.status).sort()
}

async function assistantReplies(rig: ChatMediaRig, conv: string): Promise<number> {
  return (await rig.read(conv)).messages.filter((m) => m.role === 'assistant').length
}

describe('flow:chef-claims', () => {
  it('CHEF-C-051.1 two sends with images to one idle chat, started together, end with one reply and one 409 generation_in_flight', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-051.1' })
    const conv = await rig.conversation()
    rig.script.next({ text: 'One answer.' })
    const both = [rig.send(conv, { content: 'a', images: [IMAGE()] }), rig.send(conv, { content: 'b', images: [IMAGE()] })]
    assert.deepEqual(await statuses(both), [200, 409])
    assert.equal(await assistantReplies(rig, conv), 1)
  })

  it('CHEF-C-051.2 with a test delay inserted before the slot claim (ChatTurns option beforeClaim), two sends to one idle chat still end with one reply and one 409', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-051.2' })
    const conv = await rig.conversation()
    const deps = rig.daemon.deps
    const original = deps.chatTurns
    let delayed = 0
    const beforeClaim = async () => {
      delayed++
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    // Plan section 3.3 and 7: the seam is an optional `beforeClaim` port in the ChatTurns constructor options.
    const Turns = ChatTurns as unknown as new (announce: undefined, options: { beforeClaim: () => Promise<void> }) => ChatTurns
    deps.chatTurns = new Turns(undefined, { beforeClaim })
    t.after(() => {
      deps.chatTurns = original
    })
    rig.script.next({ text: 'One answer.' })
    const both = [rig.send(conv, { content: 'a' }), rig.send(conv, { content: 'b' })]
    const answered = await statuses(both)

    assert.ok(delayed >= 1, 'the send route awaited the beforeClaim seam before claiming')
    assert.deepEqual(answered, [200, 409])
    assert.equal(await assistantReplies(rig, conv), 1)
  })

  it("CHEF-C-051.3 a send refused 409 generation_in_flight leaves the holding turn in place: that turn's Stop still stops it and its reply completes", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-051.3' })
    const conv = await rig.conversation()
    const holding = await heldReply(rig, conv)
    const refused = await refusalOf(rig.send(conv, { content: 'b', images: [IMAGE()] }))
    assert.deepEqual({ status: refused.status, code: refused.error.code }, { status: 409, code: 'generation_in_flight' })

    const stop = await rig.stopTurn(conv)
    assert.deepEqual(stop, { status: 200, body: { ok: true, stopped: true } }, 'the Stop finds the holding turn')
    await holding.finished()
    assert.equal(holding.frames.at(-1)?.event, 'done', 'the holding turn ends its stream')
    const replies = await rig.messages(conv, 'assistant')
    assert.equal(replies.length, 1, 'one reply, the holding turn\'s')
    assert.equal(replies[0].content, 'Thinking about it at some length before answering.')
    assert.equal(replies[0].stats?.aborted, true, 'the stored reply is the stopped one')

    rig.script.next({ text: 'Free again.' })
    const next = await rig.send(conv, { content: 'c' }).finished()
    assert.equal(next.status, 200, 'the chat is free once the holding turn stopped')
  })

  it('CHEF-C-053.1 three forced sends with one request key, started while the first is under way and the first refused, end with at most one stored reply and one job', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-053.1' })
    const conv = await rig.conversation()
    const intake = holdIntake(t, rig, { held: [0], refuse: { 0: 'queue_full' } })
    const first = rig.send(conv, { content: '/image a fox', requestKey: 'three' })
    await intake.call(0).made
    const later = [rig.send(conv, { content: '/image a fox', requestKey: 'three' }), rig.send(conv, { content: '/image a fox', requestKey: 'three' })]
    await new Promise((resolve) => setTimeout(resolve, 100))
    intake.call(0).release()
    await statuses([first, ...later])
    await new Promise((resolve) => setTimeout(resolve, 200))

    assert.ok(rig.backend.accepted.length <= 1, `at most one job; ${rig.backend.accepted.length} reached the backend`)
    assert.ok((await assistantReplies(rig, conv)) <= 1, 'at most one stored reply')
    assert.ok(intake.calls <= 2, `the refused send and at most one fresh send reached the intake; ${intake.calls} did`)
  })

  it('CHEF-C-053.4 no module-level registry of forced sends exists; the daemon wiring holds the RequestKeyClaims', () => {
    const forcedRoutes = readFileSync(new URL('../media/forced-routes.ts', import.meta.url), 'utf8')
    const moduleLevel = forcedRoutes.split('\n').filter((line) => /^(const|let|var)\s+\w+\s*(:[^=]+)?=\s*new\s+(Weak)?Map\b/.test(line))
    assert.deepEqual(moduleLevel, [], 'forced-routes.ts holds no module-level map of sends')
    const turns = readFileSync(new URL('../chat-turns.ts', import.meta.url), 'utf8')
    assert.match(turns, /new RequestKeyClaims\(/, 'ChatTurns, one per daemon, builds the registry (plan section 3.3)')
  })

  it('CHEF-C-054.1 with the parent intake delayed, a forced Regenerate of an /image message and a text send started together end with one accepted and one 409, and the shown branch holds one reply to the question', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-054.1' })
    const conv = await rig.conversation()
    const forced = await finishedForcedReply(rig, conv)
    const intake = holdIntake(t, rig, { held: [0] })
    const regenerate = rig.continueTurn(conv, { regenerate: true, messageId: forced.assistantMessageId })
    await intake.call(0).made
    rig.script.next({ text: 'A text answer.' })
    const text = rig.send(conv, { content: 'tell me a joke' })
    await new Promise((resolve) => setTimeout(resolve, 150))
    intake.call(0).release()
    const answered = await statuses([regenerate, text])

    assert.deepEqual(answered, [200, 409])
    const shown = (await rig.read(conv)).messages
    const question = shown.findIndex((m) => m.role === 'user' && m.content.startsWith('/image'))
    const repliesToQuestion = shown.slice(question + 1).findIndex((m) => m.role === 'user')
    const after = repliesToQuestion < 0 ? shown.slice(question + 1) : shown.slice(question + 1, question + 1 + repliesToQuestion)
    assert.equal(after.filter((m) => m.role === 'assistant').length, 1, `the question has one reply on the shown branch: ${shown.map((m) => m.role).join(',')}`)
  })

  it('CHEF-C-054.3 a forced Regenerate refused by media generation leaves the chat idle: a send right after it is accepted', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-054.3' })
    const conv = await rig.conversation()
    const forced = await finishedForcedReply(rig, conv)
    holdIntake(t, rig, { refuse: { 0: 'queue_full' } })
    const refused = rig.continueTurn(conv, { regenerate: true, messageId: forced.assistantMessageId })
    await refused.finished().catch(() => undefined)
    assert.equal(refused.status, 429, 'precondition: the forced Regenerate was refused')
    rig.script.next({ text: 'Accepted.' })
    const next = rig.send(conv, { content: 'next' })
    await next.finished()
    assert.equal(next.status, 200)
  })

  it('CHEF-C-054.3 a forced Save & Resend refused by media generation leaves the chat idle: a send right after it is accepted', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-054.3' })
    const conv = await rig.conversation()
    await finishedForcedReply(rig, conv)
    const question = (await rig.read(conv)).messages.find((m) => m.role === 'user')
    assert.ok(question)
    holdIntake(t, rig, { refuse: { 0: 'queue_full' } })
    const refused = rig.continueTurn(conv, { edit: { messageId: question.id, content: '/video calm waves' } })
    await refused.finished().catch(() => undefined)
    assert.equal(refused.status, 429, 'precondition: the forced Save & Resend was refused')
    rig.script.next({ text: 'Accepted.' })
    const next = rig.send(conv, { content: 'next' })
    await next.finished()
    assert.equal(next.status, 200)
  })
})

