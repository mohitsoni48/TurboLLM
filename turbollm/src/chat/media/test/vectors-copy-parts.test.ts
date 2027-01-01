// mgch_copy_parts over the planned domain/copy-parts.ts: what a fork (and the vector's edit case, by the same rule)
// copies of a reply's generation parts. An owning part becomes a reference with the same job ID and media item IDs
// whose source is the message that owns the media; a reference stays as it is, keeping its first source. Text is the
// message's content, copied by the database row copy, so the vector's text parts pass through around the domain call.
// `media_store_calls` is empty by construction: copy-parts.ts is pure and receives no media store; the media store's
// call log over a real fork is observed by flow:mgch-fork-references.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'

interface StoredGenerationPart {
  partId: string
  origin: 'forced' | 'tool'
  kind: 'owning' | 'reference'
  jobId: string | null
  lastState: string
  requested: Record<string, unknown>
  mediaItems: { id: string }[]
  /** Set on a reference: the message whose part owns the job and its media. */
  source?: { messageId: string }
}

type CopyPartsForFork = (parts: readonly StoredGenerationPart[], fromMessageId: string) => StoredGenerationPart[]

type VectorPart =
  | { type: 'text'; text: string }
  | { type: 'generation'; kind: 'owning'; job_id: string; media_ids: string[]; origin: string }
  | { type: 'generation'; kind: 'reference'; job_id: string; media_ids: string[]; source_origin: string }

const vectors = loadChatVectors<{ operation: 'fork' | 'edit'; parts: VectorPart[] }, { parts: VectorPart[]; media_store_calls: unknown[] }>('mgch_copy_parts')

/** The message the copied reply is read from: the owning message of an owning part, else (a reply already copied
 *  once) a message of the earlier fork, which must not replace the reference's first source. */
function messageCopiedFrom(parts: VectorPart[]): string {
  const owning = parts.find((p) => p.type === 'generation' && p.kind === 'owning')
  return owning && 'origin' in owning ? owning.origin : 'message-of-the-earlier-fork'
}

function storedPart(part: Extract<VectorPart, { type: 'generation' }>, index: number): StoredGenerationPart {
  const stored: StoredGenerationPart = {
    partId: `part-${index}`,
    origin: 'tool',
    kind: part.kind,
    jobId: part.job_id,
    lastState: part.media_ids.length > 0 ? 'done' : 'rendering',
    requested: { mode: 'text_to_image', prompt: 'fox' },
    mediaItems: part.media_ids.map((id) => ({ id })),
  }
  if ('source_origin' in part) stored.source = { messageId: part.source_origin }
  return stored
}

function inVectorSpelling(part: StoredGenerationPart): VectorPart {
  const common = { type: 'generation' as const, job_id: part.jobId ?? '', media_ids: part.mediaItems.map((m) => m.id) }
  if (part.kind === 'reference') return { ...common, kind: 'reference', source_origin: part.source?.messageId ?? '' }
  return { ...common, kind: 'owning', origin: '' }
}

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const copyPartsForFork = await seamFunction<CopyPartsForFork>('chat/media/domain/copy-parts.ts', 'copyPartsForFork', chatCaseCriteria(vectors, entry))
    const generationParts = entry.input.parts.flatMap((p, i) => (p.type === 'generation' ? [storedPart(p, i)] : []))
    const copies = copyPartsForFork(generationParts, messageCopiedFrom(entry.input.parts))
    assert.equal(copies.length, generationParts.length, 'every generation part is copied, one copy each')
    let next = 0
    const parts = entry.input.parts.map((p) => (p.type === 'text' ? p : inVectorSpelling(copies[next++])))

    assert.deepEqual({ parts, media_store_calls: [] }, entry.expect)
  })
}
