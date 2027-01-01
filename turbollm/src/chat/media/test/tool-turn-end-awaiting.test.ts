// flow:mgch-turn-end-awaiting-approval (daemon half: MGCH-C-091.1 to .5): a turn that ends while a generate call
// awaits approval (Stop, the wait running out with nothing after it, a daemon restart, an engine error) still stores
// the reply holding that call, with its prompt, after the text written before it, in a not-run state, and no job
// exists for it. Observed through the conversation read and the parent's queue, as the web client reads them; the web
// half renders the stored reply in web/src/media/chat/not-run-row.test.tsx.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Deps } from '../../../deps'
import { crashImageOf, rebootOnDataDir, type RebootedDaemon } from '../../../media/test/test-support/progress-restart'
import { seamFunction } from '../../../media/test/test-support/seam'
import { TestBackend } from '../../../media/test/test-support/test-backend'
import { ChatMediaRig, type ConversationView, type MessageView } from './test-support/chat-media-rig'
import { comparableParts, expireApproval, notRunPart, setApprovalWait, storedCall } from './test-support/not-run'
import { approvalAsked, GENERATE_IMAGE, GENERATE_VIDEO, turnMeta } from './test-support/tool-flow'

const FOX = 'a red fox'
const WAVES = 'waves at dusk'

/** The test-only hook the owner chose for the error run (MGCH-R20-SF-6): the test daemon ends the chat's running
 *  turn with an engine error while its call awaits approval. Planned seam, named here for the implementer. */
type EndTurnWithEngineError = (deps: Deps, convId: string, message: string) => boolean

/** Sends `text` to a new chat whose model writes `before` (in chunks) and then calls `tool`, and waits for the
 *  approval bar. */
async function awaitingCall(rig: ChatMediaRig, tool: string, prompt: string, before: string[], callId: string) {
  const chat = await rig.conversation()
  rig.script.next(...before.map((text) => ({ text })), { call: tool, args: { prompt }, id: callId })
  rig.script.next({ text: 'unexpected later round' })
  const turn = rig.send(chat, { content: 'draw' })
  const { assistantMessageId } = await turnMeta(turn)
  await approvalAsked(turn, callId)
  return { chat, turn, replyId: assistantMessageId }
}

function replyIn(conversation: ConversationView, replyId: string, criterion: string): MessageView {
  const reply = conversation.messages.find((m) => m.id === replyId)
  assert.ok(reply, `${criterion}: the chat holds no assistant message ${replyId}; it holds [${conversation.messages.map((m) => `${m.role}:${m.id}`).join(', ')}]`)
  return reply
}

function assertNotEmpty(reply: MessageView, criterion: string): void {
  assert.ok((reply.parts ?? []).length > 0, `${criterion}: the stored assistant message has no parts (content ${JSON.stringify(reply.content)})`)
}

async function readOn(daemon: RebootedDaemon, convId: string): Promise<ConversationView> {
  const res = await fetch(`${daemon.origin}/api/v1/conversations/${encodeURIComponent(convId)}`)
  assert.equal(res.status, 200, `the restarted daemon reads chat ${convId}: ${res.status}`)
  return (await res.json()) as ConversationView
}

test('MGCH-C-091.1 vector:mgch_unrun_call/uc-003 Stop while a generate_image call awaits approval stores the reply holding the call with its prompt, not run (stopped), and no job', async (t) => {
  const criterion = 'MGCH-C-091.1'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const callId = 'call_stop'
  const { chat, turn, replyId } = await awaitingCall(rig, GENERATE_IMAGE, FOX, ['Let me draw that.'], callId)

  const stop = await rig.stopTurn(chat)
  assert.equal(stop.body.stopped, true, `${criterion}: precondition, Stop found the waiting turn: ${JSON.stringify(stop.body)}`)
  await turn.finished()

  const reply = replyIn(await rig.read(chat), replyId, criterion)
  assert.deepEqual(comparableParts(reply), [{ type: 'text', text: 'Let me draw that.' }, notRunPart(GENERATE_IMAGE, FOX, 'stopped')], `${criterion}: the stored parts`)
  const record = await storedCall(rig, chat, replyId, callId, criterion)
  assert.deepEqual({ notRun: record.notRun, prompt: (record.args as Record<string, unknown> | undefined)?.prompt }, { notRun: 'stopped', prompt: FOX }, `${criterion}: the stored call record`)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: no job was created`)
})

test('MGCH-C-091.2 vector:mgch_unrun_call/uc-003 the chat read after that Stop (what a reload shows) holds a non-empty assistant message with the call not run (stopped)', async (t) => {
  const criterion = 'MGCH-C-091.2'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const callId = 'call_stop_reload'
  const { chat, turn, replyId } = await awaitingCall(rig, GENERATE_IMAGE, FOX, [], callId)
  await rig.stopTurn(chat)
  await turn.finished()

  const reply = replyIn(await rig.read(chat), replyId, criterion)
  assertNotEmpty(reply, criterion)
  assert.deepEqual(comparableParts(reply), [notRunPart(GENERATE_IMAGE, FOX, 'stopped')], `${criterion}: the stored parts`)
})

test('MGCH-C-091.3 vector:mgch_unrun_call/uc-004 a turn whose only content is an expired generate_image call, with no text after it, is stored holding that call, not run (expired)', async (t) => {
  const criterion = 'MGCH-C-091.3'
  const rig = await ChatMediaRig.boot(t, { criterion })
  await setApprovalWait(rig)
  const chat = await rig.conversation()
  const callId = 'call_expired_only'
  rig.script.next({ call: GENERATE_IMAGE, args: { prompt: FOX }, id: callId })
  // After the tool result the model writes nothing, however often it is asked.
  rig.script.respondWith(() => [{ text: '' }])
  const turn = await expireApproval(t, () => rig.send(chat, { content: 'fox' }), callId)
  const { assistantMessageId } = await turnMeta(turn)
  await turn.finished()

  const reply = replyIn(await rig.read(chat), assistantMessageId, criterion)
  assertNotEmpty(reply, criterion)
  assert.deepEqual(comparableParts(reply), [notRunPart(GENERATE_IMAGE, FOX, 'expired')], `${criterion}: the stored parts`)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: no job`)
})

test('MGCH-C-091.4 vector:mgch_unrun_call/uc-005 after a hard kill while a generate_video call awaits approval, the restarted daemon shows the call with its prompt not run (stopped), the message is not empty, and no job exists', async (t) => {
  const criterion = 'MGCH-C-091.4'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const callId = 'call_restart'
  const { chat, replyId } = await awaitingCall(rig, GENERATE_VIDEO, WAVES, [], callId)

  const restarted = await rebootOnDataDir(crashImageOf(rig.daemon.dataDir), { backends: { test: new TestBackend() } })
  t.after(() => restarted.stop())

  const reply = replyIn(await readOn(restarted, chat), replyId, criterion)
  assertNotEmpty(reply, criterion)
  assert.deepEqual(comparableParts(reply), [notRunPart(GENERATE_VIDEO, WAVES, 'stopped')], `${criterion}: the stored parts after the restart`)
  const call = (reply.toolCalls ?? []).find((c) => c.id === callId)
  assert.deepEqual({ notRun: call?.notRun, awaitingApproval: call?.awaitingApproval }, { notRun: 'stopped', awaitingApproval: undefined }, `${criterion}: the startup reconcile closed the waiting call: ${JSON.stringify(reply.toolCalls)}`)
  const queue = await restarted.client.queue()
  assert.deepEqual(queue.body.jobs.map((j) => j.id), [], `${criterion}: the restarted queue holds no job`)
})

test('MGCH-C-091.4 vector:mgch_unrun_call/uc-005 after a real stop of the daemon while a generate_video call awaits approval, the restarted daemon shows the call not run (stopped)', async (t) => {
  const criterion = 'MGCH-C-091.4 real stop'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const callId = 'call_real_stop'
  const { chat, replyId } = await awaitingCall(rig, GENERATE_VIDEO, WAVES, [], callId)

  await rig.stop()
  const restarted = await rebootOnDataDir(rig.daemon.dataDir, { backends: { test: new TestBackend() } })
  t.after(() => restarted.stop())

  const reply = replyIn(await readOn(restarted, chat), replyId, criterion)
  assertNotEmpty(reply, criterion)
  assert.deepEqual(comparableParts(reply), [notRunPart(GENERATE_VIDEO, WAVES, 'stopped')], `${criterion}: the stored parts after the restart`)
})

test('MGCH-C-091.5 vector:mgch_unrun_call/uc-006 text the model wrote before a call awaiting approval at Stop is kept in the stored message, before the call', async (t) => {
  const criterion = 'MGCH-C-091.5'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const callId = 'call_after_text'
  const { chat, turn, replyId } = await awaitingCall(rig, GENERATE_IMAGE, FOX, ['Let me ', 'draw that.'], callId)
  await rig.stopTurn(chat)
  await turn.finished()

  const reply = replyIn(await rig.read(chat), replyId, criterion)
  assert.deepEqual(comparableParts(reply), [{ type: 'text', text: 'Let me draw that.' }, notRunPart(GENERATE_IMAGE, FOX, 'stopped')], `${criterion}: the text comes before the call`)
})

test('MGCH-C-091.1 MGCH-C-091.5 vector:mgch_unrun_call/uc-007 (MGCH-R20-SF-6) an engine error ending the reply while a call awaits approval keeps the text and the call, not run (stopped)', async (t) => {
  const criterion = 'MGCH-C-091 error run'
  const endTurnWithEngineError = await seamFunction<EndTurnWithEngineError>('chat/turn-test-hooks.ts', 'endTurnWithEngineError', criterion)
  const rig = await ChatMediaRig.boot(t, { criterion })
  const callId = 'call_engine_error'
  const { chat, turn, replyId } = await awaitingCall(rig, GENERATE_IMAGE, FOX, ['One moment.'], callId)

  assert.equal(endTurnWithEngineError(rig.daemon.deps, chat, 'connection reset'), true, `${criterion}: the hook found the waiting turn`)
  await turn.finished()

  const reply = replyIn(await rig.read(chat), replyId, criterion)
  assert.deepEqual(comparableParts(reply), [{ type: 'text', text: 'One moment.' }, notRunPart(GENERATE_IMAGE, FOX, 'stopped')], `${criterion}: the stored parts`)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: no job`)
})
