// mgch_reply_parts over the planned domain/reply-parts.ts: the ordered parts of a reply's API view, built from the
// reply's timeline (text blocks and `{type: 'generation', id: partId}` blocks, plan section 4) and its stored
// generation parts. The vector's events are replayed into that stored shape the way a turn writes it: every text
// chunk is its own block (adjacent text reads as one part), a call adds a part and its block, a job end updates the
// part. The view's wire fields (camelCase) are projected onto the vector's spelling.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'

type ReplyEvent =
  | { text: string }
  | { call: 'generate_image' | 'generate_video'; job_id: string }
  | { done: string; media: { id: string; type: 'image' | 'video' }[] }

type TimelineBlock = { type: 'text'; text: string } | { type: 'generation'; id: string }

interface StoredGenerationPart {
  partId: string
  origin: 'forced' | 'tool'
  toolCallId?: string
  kind: 'owning' | 'reference'
  jobId: string | null
  lastState: string
  requested: Record<string, unknown>
  mediaItems: { id: string; type: 'image' | 'video'; width: number; height: number; durationS: number | null }[]
}

interface StoredReply {
  content: string
  timeline: TimelineBlock[]
  generationParts: StoredGenerationPart[]
}

type ReplyPart =
  | { type: 'text'; text: string }
  | { type: 'generation'; partId: string; jobId: string | null; state: string }
  | { type: 'image' | 'video'; partId: string; jobId: string | null; mediaId: string; width: number; height: number; durationS?: number | null }

type ReplyParts = (reply: StoredReply) => ReplyPart[]

const vectors = loadChatVectors<{ events: ReplyEvent[] }, { parts: Record<string, unknown>[] }>('mgch_reply_parts')

/** The reply as a turn stores it after these events. */
function storedReplyAfter(events: ReplyEvent[]): StoredReply {
  const reply: StoredReply = { content: '', timeline: [], generationParts: [] }
  for (const event of events) {
    if ('text' in event) {
      reply.content += event.text
      reply.timeline.push({ type: 'text', text: event.text })
    } else if ('call' in event) {
      const partId = `part-${event.job_id}`
      const mode = event.call === 'generate_image' ? 'text_to_image' : 'text_to_video'
      reply.generationParts.push({ partId, origin: 'tool', toolCallId: `call-${event.job_id}`, kind: 'owning', jobId: event.job_id, lastState: 'queued', requested: { mode, prompt: 'fox' }, mediaItems: [] })
      reply.timeline.push({ type: 'generation', id: partId })
    } else {
      const part = reply.generationParts.find((p) => p.jobId === event.done)
      assert.ok(part, `vector ends job ${event.done}, which no call started`)
      part.lastState = 'done'
      part.mediaItems = event.media.map((m) => ({ id: m.id, type: m.type, width: 1024, height: 768, durationS: m.type === 'video' ? 4 : null }))
    }
  }
  return reply
}

function inVectorSpelling(part: ReplyPart): Record<string, unknown> {
  if (part.type === 'text') return { type: 'text', text: part.text }
  if (part.type === 'generation') return { type: 'generation', job_id: part.jobId }
  return { type: part.type, job_id: part.jobId, media_id: part.mediaId }
}

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const replyParts = await seamFunction<ReplyParts>('chat/media/domain/reply-parts.ts', 'replyParts', chatCaseCriteria(vectors, entry))

    assert.deepEqual({ parts: replyParts(storedReplyAfter(entry.input.events)).map(inVectorSpelling) }, entry.expect)
  })
}
