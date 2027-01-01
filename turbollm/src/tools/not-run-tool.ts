// A turn tool whose calls that never ran show as not run, never as done (MGCH-C-090, MGCH-C-091, MGCH-C-092,
// MGCH-C-113): told as a call starts waiting for its approval and as a call ends at the gate without running, and
// able to withhold itself for the rest of its turn. Only the generate tools are such tools; every other tool keeps the
// executor's existing frames.
import type { NotRunReason } from '../contract/chat'
import type { TurnTool, TurnToolCall } from './turn-tool'

export type { NotRunReason }

export interface NotRunTurnTool extends TurnTool {
  /** The result the model reads for a call while the tool is withheld for the rest of the turn, or null while it is
   *  offered. A withheld tool is left out of the turn's next requests, and a call to it is not run (declined). */
  withheldResult(): string | null
  /** Call `call` starts waiting for its approval. */
  awaitingApproval(call: TurnToolCall): void
  /** Call `call` ended at the gate without running, for `reason`. */
  notRun(call: TurnToolCall, reason: NotRunReason): void
}

export function showsNotRun(tool: TurnTool | undefined): tool is NotRunTurnTool {
  const candidate = tool as Partial<NotRunTurnTool> | undefined
  return typeof candidate?.withheldResult === 'function' && typeof candidate.awaitingApproval === 'function' && typeof candidate.notRun === 'function'
}
