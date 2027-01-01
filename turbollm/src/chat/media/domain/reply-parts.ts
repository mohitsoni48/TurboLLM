// The API view of a reply (MGCH-C-021, MGCH-C-037.3, MGCH-C-090, MGCH-C-091): its ordered text, image and video parts
// and its generate calls that never ran, from the message's timeline (text, generation and tool blocks), its stored
// generation parts and its tool calls. Adjacent text reads as one part; a done part with media reads as one image or
// video part per item; any other part reads as a generation part; a placed call that never ran reads as a tool call
// part with its prompt and why it did not run.
import type { NotRunReason } from '../../../contract/chat'
import type { GenerationPart } from './generation-part'

export type ReplyPart =
  | { type: 'text'; text: string }
  | { type: 'generation'; partId: string; jobId: string | null; state: string }
  | { type: 'image' | 'video'; partId: string; jobId: string | null; mediaId: string; width: number; height: number; durationS?: number | null }
  | { type: 'tool_call'; callId: string; tool: string; prompt: string; status: NotRunReason }

/** A tool call as the reply stores it: only a generate call that never ran carries `notRun`. */
export interface StoredCall {
  id: string
  name: string
  args: Record<string, unknown>
  notRun?: NotRunReason
}

export interface StoredReply {
  content: string
  timeline?: readonly { type: string; text?: string; id?: string }[] | null
  generationParts: readonly GenerationPart[]
  toolCalls?: readonly StoredCall[]
}

export function replyParts(reply: StoredReply): ReplyPart[] {
  const { parts, placed, placedText } = timelineParts(reply)
  // Text written after the last block (the reply's tail once its last call returned) is in the content only.
  if (parts.length > 0 && reply.content.length > placedText) appendText(parts, reply.content.slice(placedText))
  // A reply stored without a timeline (or with parts the timeline does not place): its text, then its parts.
  if (parts.length === 0 && reply.content) parts.push({ type: 'text', text: reply.content })
  for (const part of reply.generationParts) if (!placed.has(part.partId)) parts.push(...partView(part))
  return parts
}

type TimelineBlock = NonNullable<StoredReply['timeline']>[number]

/** The parts the reply's timeline places, in its order, with the parts it placed and how much of its text. */
function timelineParts(reply: StoredReply): { parts: ReplyPart[]; placed: Set<string>; placedText: number } {
  const byId = new Map(reply.generationParts.map((part) => [part.partId, part]))
  const unrun = new Map((reply.toolCalls ?? []).flatMap((call) => (call.notRun ? [[call.id, notRunPart(call, call.notRun)] as const] : [])))
  const placed = new Set<string>()
  const parts: ReplyPart[] = []
  let placedText = 0
  for (const block of reply.timeline ?? []) {
    if (block.type === 'text' && block.text) {
      appendText(parts, block.text)
      placedText += block.text.length
      continue
    }
    const part = block.type === 'generation' && block.id ? byId.get(block.id) : undefined
    if (part) placed.add(part.partId)
    parts.push(...blockParts(block, part, unrun))
  }
  return { parts, placed, placedText }
}

/** A tool or generation block's parts: a placed call that never ran, or a placed generation part. */
function blockParts(block: TimelineBlock, part: GenerationPart | undefined, unrun: ReadonlyMap<string, ReplyPart>): ReplyPart[] {
  if (part) return partView(part)
  const call = block.type === 'tool' && block.id ? unrun.get(block.id) : undefined
  return call ? [call] : []
}

function notRunPart(call: StoredCall, status: NotRunReason): ReplyPart {
  return { type: 'tool_call', callId: call.id, tool: call.name, prompt: typeof call.args.prompt === 'string' ? call.args.prompt : '', status }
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
