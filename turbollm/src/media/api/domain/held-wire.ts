// Whether a /v1 text request is held while the chat model is swapped out for media generation, and how a held stream
// opens and is kept alive (MGAP-C-080, MGAP-C-081, MGAP-C-110).

export type HeldRoute = 'chat_completions' | 'messages' | 'embeddings'

export interface HeldPlan {
  held: boolean
  /** The stream's headers are sent at once, before the hold ends. */
  opensAtOnce: boolean
  /** Events written as soon as the stream opens. */
  openingEvents: string[]
  /** How the held stream is kept alive: SSE comments (OpenAI protocol) or `ping` events (Anthropic protocol). */
  keepalive: 'comment' | 'ping' | null
}

/** A request is held only while the GPU is swapped out and its model would run on this machine. */
export function heldRequestPlan(input: { route: HeldRoute; stream: boolean; swappedOut: boolean; targetIsLocal: boolean }): HeldPlan {
  const held = input.swappedOut && input.targetIsLocal
  const streams = held && input.stream && input.route !== 'embeddings'
  if (!streams) return { held, opensAtOnce: false, openingEvents: [], keepalive: null }
  if (input.route === 'messages') return { held, opensAtOnce: true, openingEvents: ['message_start'], keepalive: 'ping' }
  return { held, opensAtOnce: true, openingEvents: [], keepalive: 'comment' }
}
