// Which `input_image` references a generate call may name (MGCH-C-006, MGCH-C-101, MGCH-C-111): an image attachment of
// this chat, an image this chat generated, or a reference copied into it. A video, a deleted item, another chat's
// item and a reference to nothing are refused `invalid_input` on `input_image`.

export interface ReferencedItem {
  source: 'attachment' | 'generated' | 'copied'
  /** The chat the attachment, generated item or copied reference belongs to. */
  chat: string
  mediaType: 'image' | 'video'
  deleted: boolean
}

export type InputReferenceVerdict = { accepted: true } | { accepted: false; category: 'invalid_input'; field: 'input_image' }

const REFUSED: InputReferenceVerdict = { accepted: false, category: 'invalid_input', field: 'input_image' }

export function resolveInputReference(chat: string, reference: ReferencedItem | null): InputReferenceVerdict {
  if (!reference) return REFUSED
  if (reference.chat !== chat || reference.mediaType !== 'image' || reference.deleted) return REFUSED
  return { accepted: true }
}
