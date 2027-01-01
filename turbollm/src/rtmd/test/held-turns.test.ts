// flow:rtmd-held-send (RTMD-C-006.1 to RTMD-C-006.3), contract:rtmd-continue-refusals (RTMD-C-007.2, RTMD-C-007.3) and
// flow:rtmd-regenerate (RTMD-C-007.1, RTMD-C-007.4, RTMD-C-007.5). The GPU hold is the hold control of the Harness;
// waiting on it is counted (hold.waiting), never slept for.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeReplay, readCorpus } from './test-support/corpus'
import { Fixtures, VOICE_CLIP } from './test-support/fixtures'
import { waitUntil } from '../../media/test/test-support/jobs-capture'
import { HOST, RtmdDaemon } from './test-support/rtmd-daemon'
import type { Frame } from './test-support/judges'
import { SseReader } from './test-support/sse'

const events = (frames: Frame[]) => frames.flatMap((frame) => ('event' in frame ? [frame.event] : []))
const errorsOf = (frames: Frame[]) => frames.filter((frame) => 'event' in frame && frame.event === 'error') as { data: { code?: string; error?: { code?: string } } }[]
const codeOf = (frame: { data: { code?: string; error?: { code?: string } } }) => frame.data.code ?? frame.data.error?.code

test('RTMD-C-006.1 flow:rtmd-held-send: a held send answers headers and its first frame during the hold, no reply frame until the hold ends, then the scripted reply', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const id = await fx.conversation()
  rtmd.hold.start()
  const res = await rtmd.call(HOST, `/api/v1/conversations/${id}/messages`, { method: 'POST', body: { content: 'Count to six' } })
  assert.equal(res.status, 200)
  const reader = new SseReader(res)
  const [first] = await reader.take(1)
  assert.ok(rtmd.hold.isHeld, 'the first frame arrived while the hold was on')
  await waitUntil(() => rtmd.hold.waiting > 0, 'the turn waits on the hold')
  assert.equal(rtmd.engine.received('turn').length, 0, 'no reply was asked for during the hold')
  rtmd.hold.end('same')
  const rest = await reader.rest()
  const frames = [first, ...rest]
  assert.ok(events(frames).includes('done'), events(frames).join(','))
  assert.equal(events(frames).filter((name) => name === 'delta').length, 6)
  assert.equal(errorsOf(frames).length, 0)
})

for (const [criterion, back, body, code] of [
  ['RTMD-C-006.2', 'none', { content: 'Count to six' }, 'reload_failed'],
  ['RTMD-C-006.3', 'cannot_hear', { audio: [VOICE_CLIP] }, 'audio_unsupported'],
] as const) {
  test(`${criterion} flow:rtmd-held-send: a held send whose hold ends with ${back === 'none' ? 'no model' : 'a model that cannot hear'} ends with one ${code} error frame and stores neither row`, async (t) => {
    const rtmd = await RtmdDaemon.boot(t)
    const fx = new Fixtures(rtmd)
    const id = await fx.conversation()
    rtmd.hold.start()
    const res = await rtmd.call(HOST, `/api/v1/conversations/${id}/messages`, { method: 'POST', body })
    const reader = new SseReader(res)
    await reader.take(1)
    await waitUntil(() => rtmd.hold.waiting > 0, 'the turn waits on the hold')
    rtmd.hold.end(back)
    const frames = await reader.rest()
    const errors = errorsOf(frames)
    assert.equal(errors.length, 1, events(frames).join(','))
    assert.equal(codeOf(errors[0]), code)
    assert.deepEqual(rtmd.db.getMessages(id), [])
  })
}

test('RTMD-C-007.2 RTMD-C-007.3 contract:rtmd-continue-refusals: a stale Regenerate, edit with regenerate, and an edit of an inactive question are refused as recorded, with no new variant or branch', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const chat = await fx.chatWithInactiveQuestion()
  const corpus = readCorpus('chat').cases
  const cases: [string, unknown, string][] = [
    ['RTMD-C-007.2', { regenerate: true, messageId: chat.userId }, 'ch-regenerate-stale'],
    ['RTMD-C-007.3', { regenerate: true, edit: { messageId: chat.userId, content: 'Edited' } }, 'ch-continue-edit-and-regenerate'],
    ['RTMD-C-007.3', { edit: { messageId: chat.inactiveQuestionId, content: 'Edited' } }, 'ch-continue-edit-inactive'],
  ]
  for (const [criterion, body, caseId] of cases) {
    const before = fx.storeView(chat.convId)
    const rows = rtmd.db.getMessagesFromIncludingInactive(chat.convId, chat.inactiveQuestionId).length
    const res = await rtmd.call(HOST, `/api/v1/conversations/${chat.convId}/continue`, { method: 'POST', body })
    const answer = { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, body: await res.json() }
    const recorded = corpus.find((c) => c.id === caseId)
    assert.ok(recorded, caseId)
    const verdict = judgeReplay(recorded, answer, { '<origin>': rtmd.origin })
    assert.equal(verdict.reason, 'equal', `${criterion} ${caseId}: ${verdict.differences.join('; ')}`)
    assert.deepEqual(fx.storeView(chat.convId), before, `${criterion} ${caseId} changed the chat`)
    assert.equal(rtmd.db.getMessagesFromIncludingInactive(chat.convId, chat.inactiveQuestionId).length, rows, `${criterion} ${caseId} added a row`)
  }
})

test('RTMD-C-007.1 flow:rtmd-regenerate: a Regenerate with the upstream refusing answers the recorded refusal and R stays the active reply', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const turn = await fx.chatWithTurn()
  rtmd.model.up = false
  const res = await rtmd.call(HOST, `/api/v1/conversations/${turn.convId}/continue`, { method: 'POST', body: { regenerate: true, messageId: turn.replyId } })
  const answer = { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, body: await res.json() }
  const recorded = readCorpus('chat').cases.find((c) => c.id === 'ch-regenerate-upstream-refused')
  assert.ok(recorded)
  assert.equal(judgeReplay(recorded, answer, {}).reason, 'equal')
  assert.equal(rtmd.db.getMessages(turn.convId).at(-1)?.id, turn.replyId)
})

test('RTMD-C-007.4 flow:rtmd-regenerate: a held Regenerate whose hold ends with no model ends with one reload_failed error frame and R is the active reply again', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const turn = await fx.chatWithTurn()
  rtmd.hold.start()
  const res = await rtmd.call(HOST, `/api/v1/conversations/${turn.convId}/continue`, { method: 'POST', body: { regenerate: true, messageId: turn.replyId } })
  const reader = new SseReader(res)
  await reader.take(1)
  await waitUntil(() => rtmd.hold.waiting > 0, 'the turn waits on the hold')
  rtmd.hold.end('none')
  const errors = errorsOf(await reader.rest())
  assert.equal(errors.length, 1)
  assert.equal(codeOf(errors[0]), 'reload_failed')
  assert.equal(rtmd.db.getMessages(turn.convId).at(-1)?.id, turn.replyId)
})

test("RTMD-C-007.5 flow:rtmd-regenerate: a Regenerate with the engine up streams as recorded and the new reply is in R's variant group, active", async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const turn = await fx.chatWithTurn()
  const res = await rtmd.call(HOST, `/api/v1/conversations/${turn.convId}/continue`, { method: 'POST', body: { regenerate: true, messageId: turn.replyId } })
  const frames = await new SseReader(res).rest()
  const recorded = readCorpus('chat').cases.find((c) => c.id === 'ch-regenerate-stream')
  assert.ok(recorded)
  const verdict = judgeReplay(recorded, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, frames }, {})
  assert.equal(verdict.reason, 'equal', verdict.differences.join('; '))
  const active = rtmd.db.getMessages(turn.convId).at(-1)
  assert.notEqual(active?.id, turn.replyId)
  const group = active?.variantGroup ?? ''
  const members = rtmd.db.getMessageVariants(group).map((m) => m.id)
  assert.ok(members.includes(turn.replyId) && members.includes(active?.id ?? ''), `variant group ${group}: ${members}`)
})
