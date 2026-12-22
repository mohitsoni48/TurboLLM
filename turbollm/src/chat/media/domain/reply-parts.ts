// The API view of a reply (MGCH-C-021, MGCH-C-037.3): its ordered text, image and video parts, from the message's
// timeline (text blocks and generation blocks) and its stored generation parts. Adjacent text reads as one part; a
// done part with media reads as one image or video part per item; any other part reads as a generation part.
import type { GenerationPart } from './generation-part'

export type ReplyPart =
  | { type: 'text'; text: string }
  | { type: 'generation'; partId: string; jobId: string | null; state: string }
  | { type: 'image' | 'video'; partId: string; jobId: string | null; mediaId: string; width: number; height: number; durationS?: number | null }

export interface StoredReply {
  content: string
  timeline?: readonly { type: string; text?: string; id?: string }[] | null
  generationParts: readonly GenerationPart[]
}

export function replyParts(reply: StoredReply): ReplyPart[] {
  const byId = new Map(reply.generationParts.map((part) => [part.partId, part]))
  const placed = new Set<string>()
  const parts: ReplyPart[] = []
  let placedText = 0
  for (const block of reply.timeline ?? []) {
    if (block.type === 'text' && block.text) {
      appendText(parts, block.text)
      placedText += block.text.length
    }
    if (block.type !== 'generation' || !block.id) continue
    const part = byId.get(block.id)
    if (!part) continue
    placed.add(part.partId)
    parts.push(...partView(part))
  }
  // Text written after the last block (the reply's tail once its last call returned) is in the content only.
  if (placedText > 0 && reply.content.length > placedText) appendText(parts, reply.content.slice(placedText))
  // A reply stored without a timeline (or with parts the timeline does not place): its text, then its parts.
  if (placedText === 0 && reply.content) parts.unshift({ type: 'text', text: reply.content })
  for (const part of reply.generationParts) if (!placed.has(part.partId)) parts.push(...partView(part))
  return parts
}

function appendText(parts: ReplyPart[], text: string): void {
  const last = parts.at(-1)
  if (last?.type === 'text') last.text += text
  else parts.push({ type: 'text', text })
}

function partView(part: GenerationPart): ReplyPart[] {
  if (part.lastState === 'done' && part.mediaItems.length > 0) {
    return part.mediaItems.map((item) => ({
      type: item.type,
      partId: part.partId,
      jobId: part.jobId,
      mediaId: item.id,
      width: item.width,
      height: item.height,
      ...(item.type === 'video' ? { durationS: item.durationS } : {}),
    }))
  }
  return [{ type: 'generation', partId: part.partId, jobId: part.jobId, state: part.lastState }]
}
