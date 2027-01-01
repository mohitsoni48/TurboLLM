// A tool that exists for one chat turn only (GitHub #341, ADR-461 generation-core port). Its definition is built when
// the turn's tool list is built, so it can describe per-turn context; it runs after the usual approval.
import type { ToolDefinition } from './tool-registry'

export interface TurnTool {
  readonly name: string
  definition(): ToolDefinition
  /** Runs the tool for call `call`: its ID (a generate call builds its job's request key from it) and the reply's text
   *  written before it (where the call stands in the reply). The answer is the result as the model reads it, or its
   *  error. With `settle`, the call is parked (a generate call waiting on its job, MGCH-C-003.3): `result` is
   *  provisional and the turn awaits `settle` for every parked call of the round before its next request. */
  run(
    args: Record<string, unknown>,
    signal: AbortSignal,
    call?: TurnToolCall,
  ): Promise<TurnToolOutcome>
}

/** Which call of the turn a tool runs for: its ID and the reply's text written before it. */
export type TurnToolCall = { id: string; replyText: string }

/** A tool's answer as the model reads it, or its error; `settle` when the call is parked. */
export type TurnToolOutcome = { result: string; error?: string; settle?: () => Promise<{ result: string; error?: string }> }

