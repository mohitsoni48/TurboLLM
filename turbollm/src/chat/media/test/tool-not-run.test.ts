// flow:mgch-not-run-calls (daemon half: MGCH-C-090.1 to .4): a generate call whose approval wait ran out or that the
// user declined is sent and stored as not run, never as done, and no job exists for it. The web half (the row's text
// and no done mark) renders these stored and live shapes in web/src/media/chat/not-run-row.test.tsx.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { approvalTimeoutResult } from '../../../tools/execute-with-approval'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { assertNotRunFrame, assertStoredParts, expireApproval, notRunPart, setApprovalWait, storedCall, WAIT_MINUTES } from './test-support/not-run'
import { answerApproval, approvalAsked, DENIED_RESULT, GENERATE_IMAGE, GENERATE_VIDEO, sendToolTurn, turnMeta, videoRender } from './test-support/tool-flow'

const FOX = 'a red fox'
const WAVES = 'waves at dusk'

/** Turn one of the check: "Sure.", a generate_image call nobody answers, then "I could not make it." (uc-001). */
async function expiredImageTurn(t: Parameters<typeof expireApproval>[0], criterion: string) {
  const rig = await ChatMediaRig.boot(t, { criterion })
  await setApprovalWait(rig)
  const chat = await rig.conversation()
  const callId = 'call_fox'
  const turn = await expireApproval(t, () => sendToolTurn(rig, chat, 'fox please', { before: 'Sure.', call: GENERATE_IMAGE, args: { prompt: FOX }, id: callId, after: 'I could not make it.' }), callId)
  const { assistantMessageId } = await turnMeta(turn)
  await turn.finished()
  return { rig, chat, callId, turn, replyId: assistantMessageId }
}

test('MGCH-C-090.1 vector:mgch_unrun_call/uc-001 a generate_image call whose approval wait runs out is sent as not run (expired), never done, and no job exists for it', async (t) => {
  const criterion = 'MGCH-C-090.1'
  const { rig, callId, turn } = await expiredImageTurn(t, criterion)

  assertNotRunFrame(turn, callId, 'expired', criterion)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: the queue holds no job for the expired call`)
  assert.equal(rig.backend.accepted.length, 0, `${criterion}: the backend received nothing`)
  assert.equal(turn.named('part_added').length, 0, `${criterion}: no generation part`)
})

test('MGCH-C-090.2 vector:mgch_unrun_call/uc-001 the model receives the existing no-answer result for the expired call', async (t) => {
  const criterion = 'MGCH-C-090.2'
  const { rig, callId } = await expiredImageTurn(t, criterion)

  assert.equal(rig.script.toolResultFor(callId), approvalTimeoutResult(WAIT_MINUTES), `${criterion}: the model's next request carries the no-answer result`)
})

test('MGCH-C-090.3 vector:mgch_unrun_call/uc-001 uc-009 the stored reply a reload reads holds the expired call with its prompt, in order, and its record says not run (expired)', async (t) => {
  const criterion = 'MGCH-C-090.3'
  const { rig, chat, callId, replyId } = await expiredImageTurn(t, criterion)

  const record = await storedCall(rig, chat, replyId, callId, criterion)
  assert.equal(record.notRun, 'expired', `${criterion}: the stored call record is not run (expired): ${JSON.stringify(record)}`)
  assert.equal(record.awaitingApproval, undefined, `${criterion}: the stored call no longer awaits approval`)
  await assertStoredParts(
    rig,
    chat,
    replyId,
    [{ type: 'text', text: 'Sure.' }, notRunPart(GENERATE_IMAGE, FOX, 'expired'), { type: 'text', text: 'I could not make it.' }],
    criterion,
  )
})

test('MGCH-C-090.4 vector:mgch_unrun_call/uc-002 a declined generate_video call is sent and stored as not run (declined), the model gets the denied result, and no job exists', async (t) => {
  const criterion = 'MGCH-C-090.4'
  const rig = await ChatMediaRig.boot(t, { criterion })
  rig.backend.next(videoRender())
  const chat = await rig.conversation()
  const callId = 'call_waves'
  const turn = sendToolTurn(rig, chat, 'a video instead', { call: GENERATE_VIDEO, args: { prompt: WAVES }, id: callId, after: 'Okay, no video.' })
  const { assistantMessageId } = await turnMeta(turn)
  await approvalAsked(turn, callId)
  await answerApproval(rig, chat, callId, GENERATE_VIDEO, 'deny')
  await turn.finished()

  assertNotRunFrame(turn, callId, 'declined', criterion)
  assert.equal(rig.script.toolResultFor(callId), DENIED_RESULT, `${criterion}: the model receives the existing denied result`)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: no job for the declined call`)
  const record = await storedCall(rig, chat, assistantMessageId, callId, criterion)
  assert.equal(record.notRun, 'declined', `${criterion}: the stored call record is not run (declined): ${JSON.stringify(record)}`)
  await assertStoredParts(rig, chat, assistantMessageId, [notRunPart(GENERATE_VIDEO, WAVES, 'declined'), { type: 'text', text: 'Okay, no video.' }], criterion)
})
