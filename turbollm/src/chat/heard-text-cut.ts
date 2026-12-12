// The heard cut of a cascade voice reply (ADR-500 decision 6, arch 3.4). The page measures how many Markdown characters
// of the reply were heard, snapped to a sentence end; the daemon owns the saved message, so it makes the cut, marks the
// reply interrupted, and only ever shrinks it (ADR-486). Spoken (audio) replies are cut by milliseconds elsewhere
// (audio-reply-turn.ts).
import type { Deps } from '../deps.js'
import type { Message, MessageStats } from './db.js'

interface ReplyText { content: string; stats: Partial<MessageStats> }

/** The replies of `messages` still unwinding with a heard length noted, cut and marked; every other message as it is.
 *  The list given is not changed. What the next turn's history and its compaction read (PG-15, QG-2). */
export function applyPendingHeard<M extends ReplyText & { id: string; role: string }>(
  messages: M[], pending: (id: string) => number | undefined,
): M[] {
  return messages.map((message) => {
    const heardChars = message.role === 'assistant' ? pending(message.id) : undefined
    return heardChars === undefined ? message : cutReplyToHeard(message, heardChars)
  })
}

/** Cuts a saved reply to what was heard and saves it. `unchanged` when the reply was edited, when a cut as small or
 *  smaller is already applied (it only ever shrinks), or when the cut would keep everything. */
export function applyHeardCharsToSavedReply(d: Pick<Deps, 'db'>, msg: Message, heardChars: number): 'saved' | 'unchanged' {
  if (msg.edited || isAlreadyCutAsSmall(msg, heardChars) || keepsEverything(msg.content, heardChars)) return 'unchanged'
  const cut = cutReplyToHeard(msg, heardChars)
  d.db.updateMessage(msg.id, { content: cut.content, stats: cut.stats })
  return 'saved'
}

/** A copy of the reply cut to what was heard and marked interrupted. A cut that keeps everything leaves it as it is. */
export function cutReplyToHeard<R extends ReplyText>(reply: R, heardChars: number): R {
  if (keepsEverything(reply.content, heardChars)) return reply
  return {
    ...reply,
    content: cutToHeardChars(reply.content, heardChars),
    stats: { ...reply.stats, interrupted: true, heardChars },
  }
}

export function cutToHeardChars(content: string, heardChars: number): string {
  return content.slice(0, Math.min(heardChars, content.length)).trimEnd()
}

function keepsEverything(content: string, heardChars: number): boolean {
  return heardChars >= content.length
}

function isAlreadyCutAsSmall(msg: Message, heardChars: number): boolean {
  return msg.stats.heardChars !== undefined && msg.stats.heardChars <= heardChars
}
