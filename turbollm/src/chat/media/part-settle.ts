// A part's job ended: the stored part keeps the state it ended in and the items it stored, unless a Retry has already
// given the part another job (MGCH-C-034.2).
import type { ConversationStore } from '../db'
import { updatePart } from './generation-parts-store'
import type { PartEnd } from './part-stream'

export function settlePart(db: ConversationStore, messageId: string, partId: string, jobId: string, end: PartEnd): void {
  const current = db.getMessage(messageId)?.generationParts?.find((part) => part.partId === partId)
  if (current?.jobId !== jobId) return
  updatePart(db, messageId, partId, { lastState: end.state, mediaItems: end.mediaItems })
}
