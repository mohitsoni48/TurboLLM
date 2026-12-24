// The Details answer of a chat generation part (MGCH-C-038.3, MGCH-C-038.4, MGCH-C-094): what the daemon's Details
// route answers (chat/media/chat-media-routes.ts) and the web client narrows a read to (web/src/media/chat/
// details-answer.ts), declared once so the two cannot drift again. Types only (contract.test.ts).

/** The part's job record, as the parent's job status read answers it, less the submitter's credential and the request
 *  key, which Details never answers (MGCH-R20-SB-8). Only the fields Details relies on are declared. */
export interface DetailsJobRecord {
  id: string
  mode: string
  state: string
  requested: Record<string, unknown>
  resolved: Record<string, unknown>
  workflow: { name: string; version: string | number } | null
  ignored_fields: string[]
}

/** One of the part's media records, as the parent's media read (`GET /api/v1/media/:id`) answers it (MGCH-R20-SF-1).
 *  Only the fields Details relies on are declared. */
export interface DetailsMediaRecord {
  id: string
  media_type: string
  width?: number | null
  height?: number | null
  duration_s?: number | null
}

export interface PartDetailsAnswer {
  job: DetailsJobRecord
  media: DetailsMediaRecord[]
}
