// contract:mgch-withheld-tools (MGCH-C-092.1 to .4): a generate tool whose call expired or was declined is not offered
// again for the rest of that turn, the other generate tool still is, and the next turn offers both. model-script stands
// for a model that retries: whenever a request offers the tool it wants, it calls that tool again. The retries are
// bounded, so without the rule the check fails on the offers and the approval count, never on a timeout. Plus the
// owner's answer MGCH-R20-SF-3: a call to a withheld tool is not run, is shown as not run (declined), and the model
// reads that the tool is not available for the rest of the turn.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import type { ChatTurn } from './test-support/chat-turn'
import type { ModelRequest, ScriptStep } from './test-support/model-script'
import { assertNotRunFrame, expireApproval, setApprovalWait } from './test-support/not-run'
import { answerApproval, GENERATE_IMAGE, GENERATE_VIDEO, turnMeta } from './test-support/tool-flow'

const GIVE_UP = 'I cannot make it.'
/** The most calls the retrying model makes in one test, so a daemon without the rule still ends the turn. */
const MAX_CALLS = 4

type Wanted = typeof GENERATE_IMAGE | typeof GENERATE_VIDEO

/** A model that calls the first tool of `wants` the request still offers, at most MAX_CALLS times in all. */
function retryingModel(rig: ChatMediaRig, prefix: string, wants: Wanted[]): { calls: { id: string; tool: Wanted }[] } {
  const calls: { id: string; tool: Wanted }[] = []
  rig.script.respondWith((request: ModelRequest): ScriptStep[] => {
    const offered = new Set(request.tools.map((tool) => tool.name))
    const tool = wants.find((name) => offered.has(name))
    if (!tool || calls.length >= MAX_CALLS) return [{ text: GIVE_UP }]
    const id = `${prefix}_${calls.length + 1}`
    calls.push({ id, tool })
    return [{ call: tool, args: { prompt: 'a red fox' }, id }]
  })
  return { calls }
}

function awaitingFrames(turn: ChatTurn, tool?: string) {
  return turn.named('tool_call').filter((f) => f.data.status === 'awaiting_approval' && (tool === undefined || f.data.name === tool))
}

/** Declines every approval the turn asks for, as the user pressing Deny each time, until the turn ends. */
async function declineEveryApproval(rig: ChatMediaRig, chat: string, turn: ChatTurn): Promise<void> {
  const answered = new Set<unknown>()
  while (!turn.settled) {
    const next = awaitingFrames(turn).find((f) => !answered.has(f.data.id))
    if (next) {
      answered.add(next.data.id)
      await answerApproval(rig, chat, String(next.data.id), String(next.data.name), 'deny')
      continue
    }
    await Promise.race([turn.ended, new Promise((resolve) => setTimeout(resolve, 20))])
  }
}

function offeredOn(request: ModelRequest): string[] {
  return request.tools.map((tool) => tool.name)
}

test('MGCH-C-092.1 vector:mgch_tool_offer/to-009 after a generate_image call expires, the turn\'s later requests do not offer generate_image, still offer generate_video, and only one approval for generate_image appears', async (t) => {
  const criterion = 'MGCH-C-092.1'
  const rig = await ChatMediaRig.boot(t, { criterion })
  await setApprovalWait(rig)
  const chat = await rig.conversation()
  const model = retryingModel(rig, 'call_p', [GENERATE_IMAGE])
  const turn = await expireApproval(t, () => rig.send(chat, { content: 'fox' }), 'call_p_1')
  await turn.finished()

  const later = rig.script.requests.slice(1)
  assert.ok(later.length > 0, `${criterion}: precondition, the turn went on after the expiry`)
  later.forEach((request, index) => {
    assert.ok(!offeredOn(request).includes(GENERATE_IMAGE), `${criterion}: request ${index + 2} still offers generate_image [${offeredOn(request).join(', ')}]`)
    assert.ok(offeredOn(request).includes(GENERATE_VIDEO), `${criterion}: request ${index + 2} no longer offers generate_video`)
  })
  assert.equal(awaitingFrames(turn, GENERATE_IMAGE).length, 1, `${criterion}: approvals asked for generate_image in the turn`)
  assert.equal(model.calls.length, 1, `${criterion}: the model called generate_image again ${model.calls.length - 1} times`)
  assert.ok(turn.replyText().endsWith(GIVE_UP), `${criterion}: the turn ended with the model giving up: ${JSON.stringify(turn.replyText())}`)
})

test('MGCH-C-092.2 vector:mgch_tool_offer/to-010 after a generate_video call is declined, the turn\'s later requests do not offer generate_video', async (t) => {
  const criterion = 'MGCH-C-092.2'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const chat = await rig.conversation()
  retryingModel(rig, 'call_q', [GENERATE_VIDEO])
  const turn = rig.send(chat, { content: 'waves' })
  await turnMeta(turn)
  await declineEveryApproval(rig, chat, turn)

  const later = rig.script.requests.slice(1)
  assert.ok(later.length > 0, `${criterion}: precondition, the turn went on after the decline`)
  later.forEach((request, index) => {
    assert.ok(!offeredOn(request).includes(GENERATE_VIDEO), `${criterion}: request ${index + 2} still offers generate_video [${offeredOn(request).join(', ')}]`)
  })
  assert.equal(awaitingFrames(turn, GENERATE_VIDEO).length, 1, `${criterion}: approvals asked for generate_video in the turn`)
})

test('MGCH-C-092.3 vector:mgch_tool_offer/to-011 to-014 after a generate_image call is declined, the next request still offers generate_video, which then asks for approval; once that is declined too neither is offered', async (t) => {
  const criterion = 'MGCH-C-092.3'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const chat = await rig.conversation()
  const model = retryingModel(rig, 'call_r', [GENERATE_IMAGE, GENERATE_VIDEO])
  const turn = rig.send(chat, { content: 'something' })
  await turnMeta(turn)
  await declineEveryApproval(rig, chat, turn)

  const second = rig.script.requests[1]
  assert.ok(second, `${criterion}: precondition, the turn went on after the first decline`)
  assert.ok(offeredOn(second).includes(GENERATE_VIDEO), `${criterion}: the request after the decline still offers generate_video [${offeredOn(second).join(', ')}]`)
  assert.ok(!offeredOn(second).includes(GENERATE_IMAGE), `${criterion}: the request after the decline still offers generate_image [${offeredOn(second).join(', ')}]`)
  assert.deepEqual(
    awaitingFrames(turn).map((f) => f.data.name),
    [GENERATE_IMAGE, GENERATE_VIDEO],
    `${criterion}: the approvals asked in the turn, in order (calls ${JSON.stringify(model.calls)})`,
  )
  const third = rig.script.requests[2]
  assert.ok(third, `${criterion}: precondition, the turn went on after the second decline`)
  assert.deepEqual(offeredOn(third).filter((name) => name === GENERATE_IMAGE || name === GENERATE_VIDEO), [], `${criterion}: to-014 neither generate tool is offered after both were declined`)
})

test('MGCH-C-092.4 vector:mgch_tool_offer/to-012 the next message the user sends in the chat offers generate_image again after it was withheld in the turn before', async (t) => {
  const criterion = 'MGCH-C-092.4'
  const rig = await ChatMediaRig.boot(t, { criterion })
  await setApprovalWait(rig)
  const chat = await rig.conversation()
  retryingModel(rig, 'call_p', [GENERATE_IMAGE])
  const first = await expireApproval(t, () => rig.send(chat, { content: 'fox' }), 'call_p_1')
  await first.finished()
  const firstTurnRequests = rig.script.requests.length
  assert.ok(
    rig.script.requests.slice(1).every((request) => !offeredOn(request).includes(GENERATE_IMAGE)),
    `${criterion}: precondition, generate_image was withheld for the rest of the first turn`,
  )

  rig.script.next({ text: 'Trying again later.' })
  await rig.send(chat, { content: 'try again' }).finished()

  const next = rig.script.requests[firstTurnRequests]
  assert.ok(next, `${criterion}: the next turn sent no request`)
  assert.ok(offeredOn(next).includes(GENERATE_IMAGE), `${criterion}: the next turn's first request offers generate_image [${offeredOn(next).join(', ')}]`)
})

test('MGCH-C-092.2 (MGCH-R20-SF-3) a call to a generate tool withheld for the rest of the turn is not run, shown not run (declined), and the model reads that the tool is not available for the rest of this turn', async (t) => {
  const criterion = 'MGCH-C-092.2 SF-3'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const chat = await rig.conversation()
  rig.script.next({ call: GENERATE_VIDEO, args: { prompt: 'waves' }, id: 'call_declined' })
  rig.script.next({ call: GENERATE_VIDEO, args: { prompt: 'waves again' }, id: 'call_withheld' })
  rig.script.next({ text: 'Okay.' })
  const turn = rig.send(chat, { content: 'waves' })
  await turnMeta(turn)
  await declineEveryApproval(rig, chat, turn)

  assert.equal(awaitingFrames(turn, GENERATE_VIDEO).length, 1, `${criterion}: the call to the withheld tool asked for no approval`)
  assertNotRunFrame(turn, 'call_withheld', 'declined', criterion)
  assert.match(String(rig.script.toolResultFor('call_withheld')), /not available/i, `${criterion}: the model reads that the tool is not available for the rest of the turn`)
  assert.match(String(rig.script.toolResultFor('call_withheld')), /turn/i, `${criterion}: the result names the rest of the turn`)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: no job`)
})
