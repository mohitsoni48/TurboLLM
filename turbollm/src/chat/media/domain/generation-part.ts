// A generation part as a message stores it (MGCH-C-021, MGCH-C-102, MGCH-C-105, MGCH-C-111): owning (it names the job
// it submitted, whose origin is that message) or a reference (a fork's copy naming the source's job and media), its
// job's last known state, the requested fields a Retry or Regenerate submits again, and a setup refusal when no job
// was made.

export interface PartMediaItem {
  id: string
  type: 'image' | 'video'
  width: number
  height: number
  durationS: number | null
}

export interface PartRefusal {
  category: string
  reason: string
}

/** A generated item an imported chat describes but did not bring (media-generation/gallery SF-8). */
export interface NotIncludedMedia {
  type: 'image' | 'video'
  mode: string | null
  prompt: string | null
  /** ISO 8601, as the export described it. */
  createdAt: string | null
}

export interface GenerationPart {
  partId: string
  /** `imported`: brought by a chat import (media-generation/gallery MGGL-C-040, MGGL-C-041), with no job. */
  origin: 'forced' | 'tool' | 'imported'
  toolCallId?: string
  kind: 'owning' | 'reference'
  jobId: string | null
  lastState: string
  /** The submission fields as sent (snake_case, with `mode` and the input image's chat reference). */
  requested: Record<string, unknown>
  mediaItems: PartMediaItem[]
  refusal?: PartRefusal | null
  /** The job request key the part's latest submission used (a forced send's replay finds its reply by it, SF-25). */
  requestKey?: string
  /** On a reference: the message whose part owns the job and its media. */
  source?: { messageId: string }
  /** On an imported part: the description of an item the import did not bring. */
  notIncluded?: NotIncludedMedia
}

/** A timeline block placing a generation part among the reply's text blocks. */
export interface GenerationBlock {
  type: 'generation'
  id: string
}

const ENDED = new Set(['done', 'failed', 'cancelled', 'interrupted'])

export function isEndedState(state: string): boolean {
  return ENDED.has(state)
}
