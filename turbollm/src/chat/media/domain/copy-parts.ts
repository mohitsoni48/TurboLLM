// What a fork copies of a reply's generation parts (MGCH-C-081, MGCH-C-082, MGCH-C-111): an owning part becomes a
// reference with the same job ID and media item IDs whose source is the message it was copied from; a reference stays
// as it is, keeping its first source. Pure: nothing is registered, copied or re-owned in the media store.
import type { GenerationPart } from './generation-part'

export function copyPartsForFork(parts: readonly GenerationPart[], fromMessageId: string): GenerationPart[] {
  return parts.map((part) => {
    const copy: GenerationPart = { ...part, requested: { ...part.requested }, mediaItems: part.mediaItems.map((item) => ({ ...item })) }
    if (part.kind === 'reference') return copy
    return { ...copy, kind: 'reference', source: { messageId: fromMessageId } }
  })
}
