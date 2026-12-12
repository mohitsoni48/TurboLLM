// Whether a voice turn ended with something the user has to click (plan P4-11, QG-5): a tool waiting for approval, or
// a routine Confirm/Cancel card. The voice overlay covers the messages, so while this is true it steps aside to the pill
// by itself and says an answer is needed below. This is the one list of "action cards" in the voice UI: a new kind of
// card that waits for the user is added here.
import {
  isRoutineConfirmTool,
  isSupersededUpdatePreview,
  resolveConfirmTarget,
  type RoutineToolCall,
} from '../../components/routines/RoutineConfirmToolCard'
import type { ToolCallRecord } from '../chat-types'
import type { LiveBlock } from '../live-timeline'

export interface ReplyCall extends Pick<RoutineToolCall, 'name' | 'args' | 'result' | 'status'> {
  supersededPreview?: boolean
}

export const ANSWER_NEEDED_NOTICE = 'Your answer is needed below.'

/** PURE: the reply holds a card that waits for the user. */
export function replyNeedsAnswer(calls: readonly ReplyCall[]): boolean {
  return calls.some((call) => call.status === 'awaiting_approval' || waitsForConfirm(call))
}

/** A routine card shows Confirm/Cancel only for a call the card itself would gate (its own `resolveConfirmTarget`). */
function waitsForConfirm(call: ReplyCall): boolean {
  return isRoutineConfirmTool(call.name) && !call.supersededPreview && resolveConfirmTarget(call) !== null
}

/** PURE: the tool calls of a reply still streaming. */
export function liveReplyCalls(timeline: readonly LiveBlock[]): ReplyCall[] {
  const calls = timeline.flatMap((block) => (block.kind === 'tool' ? [block.call] : []))
  return calls.map((call, i) => ({
    name: call.name,
    status: call.status,
    args: call.args,
    result: call.result,
    supersededPreview: isSupersededUpdatePreview(calls, i),
  }))
}

/** PURE: the tool calls of a saved reply, as the message shows them (failed or done). */
export function savedReplyCalls(records: readonly ToolCallRecord[]): ReplyCall[] {
  return records.map((record, i) => ({
    name: record.name,
    status: record.error ? 'error' : 'done',
    args: record.args,
    result: record.result,
    supersededPreview: isSupersededUpdatePreview(records, i),
  }))
}
