// A reply's generation parts in `messages.generation_parts` (MGCH-C-021, MGCH-C-102, MGCH-C-111): a new part is
// placed in the reply's timeline after the text written before it; a part's job is read again from the parent when the
// reply is read, so a reference copied by a fork, a part retried, and a job a restart interrupted all show what their
// job is now. Reads go through ChatMediaPort only.
import { mediaKind } from '../../media/domain/content-type'
import type { ConversationStore, Message, MessageTimelineBlock } from '../db'
import type { ChatMediaPort } from './chat-media-port'
import type { GenerationPart, PartMediaItem } from './domain/generation-part'
import { type ReplyPart, replyParts } from './domain/reply-parts'

/** The media items `ids` name, as a part shows them; an ID the store no longer knows is left out. */
export function mediaItemsOf(port: ChatMediaPort, ids: readonly string[]): PartMediaItem[] {
  return ids.flatMap((id) => {
    const item = port.mediaItem(id)
    if (!item) return []
    return [{ id, type: mediaKind(item.mediaType), width: item.width ?? 0, height: item.height ?? 0, durationS: item.durationS }]
  })
}

/** Adds `part` to reply `messageId`, placed after `replyText` (the reply's text written before it). */
export function addPart(db: ConversationStore, messageId: string, part: GenerationPart, replyText: string): void {
  const message = db.getMessage(messageId)
  if (!message) return
  const timeline: MessageTimelineBlock[] = [...(message.timeline ?? [])]
  const placed = timeline.reduce((sum, block) => sum + (block.type === 'text' ? block.text.length : 0), 0)
  if (replyText.length > placed) timeline.push({ type: 'text', text: replyText.slice(placed) })
  timeline.push({ type: 'generation', id: part.partId })
  db.updateMessage(messageId, { generationParts: [...(message.generationParts ?? []), part], timeline })
}

/** Applies `patch` to part `partId` of reply `messageId`; answers the part as stored, or null. */
export function updatePart(db: ConversationStore, messageId: string, partId: string, patch: Partial<GenerationPart>): GenerationPart | null {
  const parts = db.getMessage(messageId)?.generationParts
  const at = parts?.findIndex((part) => part.partId === partId) ?? -1
  if (!parts || at < 0) return null
  parts[at] = { ...parts[at], ...patch }
  db.updateMessage(messageId, { generationParts: parts })
  return parts[at]
}

/** The part as its job stands now: the job's state and the items it stored. A job the parent does not know is left as
 *  the part last saw it. */
export function partNow(port: ChatMediaPort, part: GenerationPart): GenerationPart {
  if (!part.jobId) return part
  const snapshot = port.status(part.jobId)
  if (!snapshot) return part
  const mediaItems = snapshot.media_ids.length > 0 ? mediaItemsOf(port, snapshot.media_ids) : part.mediaItems
  return { ...part, lastState: snapshot.state, mediaItems }
}

/** A message as the conversation read returns it: its parts as their jobs stand now, and the reply's ordered view. */
export function messageView<M extends Message>(port: ChatMediaPort | null, message: M): M & { parts?: ReplyPart[] } {
  if (!message.generationParts?.length) return message
  const generationParts = port ? message.generationParts.map((part) => partNow(port, part)) : message.generationParts
  return { ...message, generationParts, parts: replyParts({ content: message.content, timeline: message.timeline, generationParts }) }
}

/** The `parts` frame a viewer attaching to reply `replyId`'s run gets first (MGCH-C-022.2): each part with its job's
 *  progress now; null when the reply holds no part. */
export function partsSoFar(port: ChatMediaPort, db: ConversationStore, replyId: string): { parts: Record<string, unknown>[] } | null {
  const parts = db.getMessage(replyId)?.generationParts
  if (!parts?.length) return null
  return {
    parts: parts.map((part) => {
      const now = partNow(port, part)
      const job = part.jobId ? port.status(part.jobId) : null
      return { partId: part.partId, jobId: part.jobId, origin: part.origin, state: now.lastState, stage: job?.stage ?? null, step: job?.step ?? 0, total: job?.total ?? 0, percent: job?.percent ?? 0, mediaItems: now.mediaItems, refusal: part.refusal ?? null }
    }),
  }
}

/** The reply of `convId` that holds a part whose request key is `requestKey`, with the question before it. */
export function storedForcedSend(db: ConversationStore, convId: string, requestKey: string): { reply: Message; question: Message | null; part: GenerationPart } | null {
  const messages = db.getMessages(convId)
  for (const [index, reply] of messages.entries()) {
    const part = reply.generationParts?.find((p) => p.requestKey === requestKey)
    if (part) return { reply, question: messages[index - 1] ?? null, part }
  }
  return null
}
