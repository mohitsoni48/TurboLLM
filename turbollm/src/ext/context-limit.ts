// turbollm/src/ext/context-limit.ts
//
// Spec 27 §7.2. This product's pitch is 200k contexts, so a long chat exceeding a smaller
// loaded model's window is an ordinary case, not an edge one. v1 refuses with
// `context_overflow` rather than truncating: silent truncation means the model answering from
// a history the integrator believes it sent, and no error to explain the difference.
import type { Deps } from '../deps.js'

/** Chars-per-token heuristic. Deliberately crude and deliberately CONSERVATIVE (a low
 *  divisor over-estimates), because a false "fits" wastes a whole generation while a false
 *  "does not fit" costs one clear, actionable error. */
const CHARS_PER_TOKEN = 3.5

/** Tokens held back for the reply. A prompt that exactly fills the window leaves no room to
 *  answer, which the engine reports as a far more confusing failure. */
export const REPLY_HEADROOM = 512

export function estimateTokens(messages: Array<{ role: string; content: string }>): number {
  let chars = 0
  for (const m of messages) chars += m.content.length + m.role.length + 4
  return Math.ceil(chars / CHARS_PER_TOKEN)
}

/** The message shapes a request carries: string, part-list or null content, past tool calls and past reasoning. */
export interface RequestMessage {
  role: string
  content?: unknown
  tool_calls?: unknown
  reasoning_content?: unknown
}

/** The daemon's rough estimate of one engine request's prompt: its messages (as `requestMessageText` renders them for
 *  sizing) plus its tool definitions. */
export function estimateRequestTokens(messages: readonly RequestMessage[], tools: readonly unknown[] = []): number {
  return estimateTokens(messages.map(requestMessageText)) + estimateToolTokens(tools)
}

/** The estimate of a request's tool definitions; 0 when it offers none. */
export function estimateToolTokens(tools: readonly unknown[]): number {
  return tools.length === 0 ? 0 : estimateTokens([{ role: 'tools', content: JSON.stringify(tools) }])
}

/** The text of a message as the template renders it, for a size estimate: text parts only (an image is the
 *  encoder's, sized apart), the calls an assistant message made, and its past reasoning (reasoning_content, which a
 *  template may show: counted, so the estimate does not fall short). */
function requestMessageText(m: RequestMessage): { role: string; content: string } {
  let text = ''
  if (typeof m.content === 'string') text = m.content
  else if (Array.isArray(m.content)) {
    for (const part of m.content) {
      const t = part && typeof part === 'object' ? (part as { text?: unknown }).text : undefined
      if (typeof t === 'string') text += t
    }
  }
  if (m.tool_calls !== undefined) text += JSON.stringify(m.tool_calls)
  if (typeof m.reasoning_content === 'string') text += m.reasoning_content
  return { role: m.role, content: text }
}

export function checkContextFits(
  d: Deps,
  messages: Array<{ role: string; content: string }>,
): { fits: boolean; estimated: number; limit: number } {
  // The loaded model's context window is Status.model.ctx — there is no top-level
  // "contextSize" field on Status anywhere in the daemon (an earlier version read one; it was
  // always undefined in production, so this check silently never fired — see openapi review C1).
  const limit = d.manager.status().model?.ctx ?? 0
  const estimated = estimateTokens(messages)
  // An unknown window is permissive: refusing a request because we could not READ the limit
  // would turn a missing field into an outage.
  if (!limit) return { fits: true, estimated, limit: 0 }
  return { fits: estimated + REPLY_HEADROOM <= limit, estimated, limit }
}
