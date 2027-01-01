// Which generate tools a chat turn offers the model (MGCH-C-001, MGCH-C-101, MGCH-C-113). The backend's availability is
// never an input: a call made with no backend set up leads to the setup card (MGCH-C-040). A tool whose call expired
// or was declined earlier in the same turn is withheld for the rest of that turn (MGCH-C-092); earlier turns are
// never an input.
import { GENERATE_TOOLS, type GenerateToolName } from './tool-names'

export interface TurnToolSettings {
  /** The chat's tool settings allow tools at all. */
  chatAllowsTools: boolean
  /** The chat model supports tool calls. */
  modelSupportsTools: boolean
  /** The chat's allowed tools; null when the chat sets no list (every tool). */
  allowedTools: readonly string[] | null
  /** The turn's credential holds `media:generate` (MGEN-C-070). */
  hasMediaGenerate: boolean
}

export function offeredGenerateTools(turn: TurnToolSettings, withheldThisTurn: ReadonlySet<GenerateToolName>): GenerateToolName[] {
  if (!turn.chatAllowsTools || !turn.modelSupportsTools || !turn.hasMediaGenerate) return []
  const allowed = turn.allowedTools
  return GENERATE_TOOLS.filter((name) => (allowed === null || allowed.includes(name)) && !withheldThisTurn.has(name))
}
