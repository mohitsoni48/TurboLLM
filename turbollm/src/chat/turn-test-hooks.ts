// Test-only hooks into a running chat turn, imported by tests and never by the daemon (MGCH-R20-SF-6): they reach a
// turn only through the seams production uses, so what they cause is what the daemon does for the same event.
import type { Deps } from '../deps'
import { EngineStreamError } from './generation-core'

/** Ends chat `convId`'s running turn with an engine error, as an engine failing while no request is in flight would
 *  (the error run of flow:mgch-turn-end-awaiting-approval): its AbortController is aborted with the failure, so a call
 *  waiting for its approval ends and the turn then ends as that failure. Answers whether the chat had a running turn. */
export function endTurnWithEngineError(deps: Deps, convId: string, message: string): boolean {
  const turn = deps.chatTurns.held(convId)
  if (!turn) return false
  turn.abort(new EngineStreamError(message))
  return true
}
