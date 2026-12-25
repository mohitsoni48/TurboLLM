// The reply length a chat conversation turn asks a short-default engine for when no explicit max tokens applies
// (CHEF-C-097, CHEF-C-114): the context window minus the daemon's rough estimate of that request's prompt, never less
// than MIN_CONTEXT_REPLY_TOKENS and never more than MAX_CONTEXT_REPLY_TOKENS. Without it, such an engine ends the reply at its own short default (mlx-lm: 512
// tokens), which a reasoning model can spend before it writes any answer.
import { estimateRequestTokens, type RequestMessage } from '../ext/context-limit'

/** value:chef.reply.min_tokens. */
export const MIN_CONTEXT_REPLY_TOKENS = 2048

/** value:chef.reply.max_tokens: the owner's ceiling, so a small model in a large window is not asked for a reply it can
 *  spend minutes reasoning through. An explicit max tokens is never capped by it. */
export const MAX_CONTEXT_REPLY_TOKENS = 8192

/** The length asked for a request whose prompt is estimated at `promptEstimate` tokens in a `contextWindow` window. */
export function contextReplyLength(contextWindow: number, promptEstimate: number): number {
  return Math.min(Math.max(contextWindow - promptEstimate, MIN_CONTEXT_REPLY_TOKENS), MAX_CONTEXT_REPLY_TOKENS)
}

/** Sets `body.max_tokens` to the context length for its own messages and tools, unless the body already names an
 *  explicit one (the chat's value capped by Settings, or Settings alone). Mutates `body`. */
export function askForContextReplyLength(body: Record<string, unknown>, contextWindow: number): void {
  if (namesExplicitLength(body.max_tokens)) return
  const messages = Array.isArray(body.messages) ? (body.messages as RequestMessage[]) : []
  const tools = Array.isArray(body.tools) ? (body.tools as unknown[]) : []
  body.max_tokens = contextReplyLength(contextWindow, estimateRequestTokens(messages, tools))
}

/** A chat value of 0 or below is no value (vector rl-006); any other value the request names is the user's. */
function namesExplicitLength(maxTokens: unknown): boolean {
  return maxTokens !== undefined && !(typeof maxTokens === 'number' && maxTokens <= 0)
}
