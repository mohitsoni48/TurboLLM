// A tool that exists for one chat turn only (GitHub #341, ADR-461 generation-core port). Its definition is built when
// the turn's tool list is built, so it can describe per-turn context; it runs after the usual approval.
import type { ToolDefinition } from './tool-registry'

export interface TurnTool {
  readonly name: string
  definition(): ToolDefinition
  run(args: Record<string, unknown>, signal: AbortSignal): Promise<{ result: string }>
}
