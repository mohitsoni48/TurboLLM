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

export interface GenerationPart {
  partId: string
  origin: 'forced' | 'tool'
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
