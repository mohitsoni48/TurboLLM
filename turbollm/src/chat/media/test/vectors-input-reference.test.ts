// mgch_input_reference over the planned domain/input-reference.ts: an `input_image` is accepted only for an image
// attachment of this chat, an image this chat generated, or a reference copied into it; a video, a deleted item,
// another chat's item and a reference to nothing are refused as `invalid_input` on `input_image`.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'
import { withCamelCaseKeys } from './test-support/domain-vector-keys'

interface ReferencedItem {
  source: 'attachment' | 'generated' | 'copied'
  /** The chat the attachment, generated item or copied reference belongs to. */
  chat: string
  mediaType: 'image' | 'video'
  deleted: boolean
}

type InputReferenceVerdict = { accepted: true } | { accepted: false; category: 'invalid_input'; field: 'input_image' }

type ResolveInputReference = (chat: string, reference: ReferencedItem | null) => InputReferenceVerdict

const vectors = loadChatVectors<{ chat: string; reference: Record<string, unknown> | null }, Record<string, unknown>>('mgch_input_reference')

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const resolveInputReference = await seamFunction<ResolveInputReference>('chat/media/domain/input-reference.ts', 'resolveInputReference', chatCaseCriteria(vectors, entry))
    const reference = entry.input.reference === null ? null : (withCamelCaseKeys(entry.input.reference) as unknown as ReferencedItem)

    assert.deepEqual(resolveInputReference(entry.input.chat, reference), entry.expect)
  })
}
