// Steps the checks of generate calls that never ran share (checks.md flow:mgch-not-run-calls,
// flow:mgch-turn-end-awaiting-approval, contract:mgch-withheld-tools): the approval wait set through the settings
// route, the wait running out under Node's mock timers (approval-gate.ts times the wait with setTimeout, and a wait of
// one minute is the shortest the settings take), and the shapes the seam plan says the turn stream and the
// conversation read carry for such a call (docs/dexter/media-generation-chat-web-typescript-plan.md, section 3,
// "Turn stream and stored shapes").
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { ChatMediaRig, MessageView } from './chat-media-rig'
import type { ChatTurn, TurnFrame } from './chat-turn'
import { approvalAsked, messageOf } from './tool-flow'

/** `tools.chatApprovalWaitMinutes` in these checks: the smallest wait that runs out (config-bounds.ts). */
export const WAIT_MINUTES = 1

const MINUTE_MS = 60_000

export type NotRunReason = 'expired' | 'declined' | 'stopped'

/** A not-run generate call in the conversation read's `parts` (vector `mgch_unrun_call`, plan section 3). */
export interface ToolCallPart {
  type: 'tool_call'
  callId: string
  tool: string
  prompt: string
  status: NotRunReason
}

/** Sets the chat approval wait through the settings route, as the settings driver does. */
export async function setApprovalWait(rig: ChatMediaRig, minutes = WAIT_MINUTES): Promise<void> {
  const answer = await rig.patchSettings({ chatApprovalWaitMinutes: minutes })
  assert.equal(answer.status, 200, `${rig.opts.criterion}: setting chatApprovalWaitMinutes answered ${answer.status} ${JSON.stringify(answer.body)}`)
}

/** Starts a turn with `start` under mock timers, waits for call `callId` to ask for approval, and lets the approval
 *  wait run out. Real timers are back before this answers, so the rest of the turn runs as it would. */
export async function expireApproval(t: TestContext, start: () => ChatTurn, callId: string): Promise<ChatTurn> {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const turn = start()
    await approvalAsked(turn, callId)
    // The awaiting_approval frame is sent just before the gate arms its timer: let that step run first.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
    t.mock.timers.tick(WAIT_MINUTES * MINUTE_MS + 5_000)
    return turn
  } finally {
    t.mock.timers.reset()
  }
}

/** The last `tool_call` frame of call `callId`: what the reply's live row shows when the turn ends. */
export function lastToolCallFrame(turn: ChatTurn, callId: string, criterion: string): TurnFrame {
  const frame = turn.named('tool_call').filter((f) => f.data.id === callId).at(-1)
  assert.ok(frame, `${criterion}: the turn sent no tool_call frame for ${callId}`)
  return frame
}

/** Asserts the live row of `callId` ended not run for `reason` and never read done. */
export function assertNotRunFrame(turn: ChatTurn, callId: string, reason: NotRunReason, criterion: string): TurnFrame {
  const frames = turn.named('tool_call').filter((f) => f.data.id === callId)
  const statuses = frames.map((f) => `${String(f.data.status)}${f.data.notRun ? `/${String(f.data.notRun)}` : ''}`)
  assert.ok(!frames.some((f) => f.data.status === 'done'), `${criterion}: ${callId} was sent as done: [${statuses.join(', ')}]`)
  const last = lastToolCallFrame(turn, callId, criterion)
  assert.deepEqual({ status: last.data.status, notRun: last.data.notRun }, { status: 'not_run', notRun: reason }, `${criterion}: the last tool_call frame of ${callId}: [${statuses.join(', ')}]`)
  return last
}

/** The stored tool call record `callId` of message `messageId`, from the conversation read. */
export async function storedCall(rig: ChatMediaRig, convId: string, messageId: string, callId: string, criterion: string): Promise<Record<string, unknown>> {
  const message = await messageOf(rig, convId, messageId)
  const call = (message.toolCalls ?? []).find((c) => c.id === callId) as Record<string, unknown> | undefined
  assert.ok(call, `${criterion}: message ${messageId} stores no tool call ${callId}: ${JSON.stringify(message.toolCalls)}`)
  return call
}

/** The `parts` of message `messageId` with only the fields the vector `mgch_unrun_call` compares. */
export function comparableParts(message: MessageView): Record<string, unknown>[] {
  return (message.parts ?? []).map((part) => {
    if (part.type === 'text') return { type: 'text', text: part.text }
    if (part.type === 'tool_call') return { type: 'tool_call', tool: part.tool, prompt: part.prompt, status: part.status }
    return { type: part.type }
  })
}

/** The conversation read's `parts` of message `messageId`, compared with the vector case's stored parts. */
export async function assertStoredParts(rig: ChatMediaRig, convId: string, messageId: string, expected: Record<string, unknown>[], criterion: string): Promise<MessageView> {
  const message = await messageOf(rig, convId, messageId)
  assert.deepEqual(comparableParts(message), expected, `${criterion}: the stored parts of ${messageId} (content ${JSON.stringify(message.content)}, toolCalls ${JSON.stringify(message.toolCalls)}, timeline ${JSON.stringify(message.timeline)})`)
  return message
}

/** A `tool_call` part as the vector writes it (without the row text and done mark the web half checks). */
export function notRunPart(tool: string, prompt: string, status: NotRunReason): Record<string, unknown> {
  return { type: 'tool_call', tool, prompt, status }
}
