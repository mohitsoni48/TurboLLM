// A turn's refusal as the send-turn steps answer it, before any route turns it into a response: the steps take no
// request, so a refusal is data the route answers with (chat/routes/chat-route-support.ts refusalAnswer).
import type { ChatTurns } from '../chat-turns'

export interface TurnRefusal {
  status: 400 | 403 | 404 | 409 | 413 | 500 | 503
  code: string
  message: string
}

export const COMPACTING_MESSAGE = 'This chat is being compacted. Try again when it finishes.'

/** Whether a step's answer is a refusal rather than what it was asked for. */
export function isTurnRefusal(value: unknown): value is TurnRefusal {
  return typeof value === 'object' && value !== null && 'status' in value && 'message' in value
}

/** The 409 for a chat whose slot `held` holds: compaction_in_progress while a manual compaction holds it, otherwise
 *  generation_in_flight with the route's own text. */
export function slotRefusal(turns: ChatTurns, held: AbortController, turnMessage: string): TurnRefusal {
  if (turns.isCompaction(held)) return { status: 409, code: 'compaction_in_progress', message: COMPACTING_MESSAGE }
  return { status: 409, code: 'generation_in_flight', message: turnMessage }
}
