// The wire shapes media-generation/chat adds to a chat (plan section 5): a reply's generation parts, the turn frames
// that report them, the parent's job snapshot and model wait state as the chat reads them, and the media and Details
// reads a result shows. Types only.
import type { NotIncludedMedia } from '@contract/media-gallery'
import type { NsfwVerdict } from '@contract/media-nsfw'

export type GenerationMode = 'text_to_image' | 'text_to_video' | 'image_to_image' | 'image_to_video'

/** One media item a done job made, as the part stores it. */
export interface GenerationMediaItem {
  id: string
  type: 'image' | 'video'
  width?: number
  height?: number
  durationS?: number | null
}

/** A refusal a part stores when its submission was refused (a setup card, MGCH-C-105). */
export interface GenerationRefusalWire {
  category: string
  reason: string
}

/** A media description an imported export carries in place of its file (media-generation/gallery MGGL-C-041, SF-8). */
export type { NotIncludedMedia }

/** One generation part of an assistant message. A reference part (a fork's or an edit's copy) follows its job
 *  read-only; an imported part (`origin: 'imported'`) has no job and may describe media the export left out. */
export interface GenerationPart {
  partId: string
  origin: 'forced' | 'tool' | 'imported'
  toolCallId?: string
  kind: 'owning' | 'reference'
  jobId: string | null
  lastState: string
  requested: { mode?: GenerationMode; prompt?: string; [field: string]: unknown }
  mediaItems: GenerationMediaItem[]
  refusal?: GenerationRefusalWire | null
  notIncluded?: NotIncludedMedia | null
}

/** The parent's job snapshot: its status read and its `mgen.job` event (MGEN-C-105). */
export interface JobSnapshot {
  id: string
  state: string
  stage: string | null
  step: number | null
  total: number | null
  percent: number | null
  jobs_ahead: number | null
  media_ids: string[]
  model?: string | null
  machine?: string | null
  end?: { category?: string; reason?: string; media_ids?: string[] } | null
}

/** The parent's model wait state: the read and the `mgen.model_wait` event (src/media/domain/model-wait.ts). */
export interface ModelWait {
  held: boolean
  reads: string | null
  count: number | null
  model: string | null
}

/** The parent's media view of one item (`GET /api/v1/media/:id`). */
export interface MediaRecord {
  id: string
  width?: number
  height?: number
  duration_s?: number | null
  media_type?: string
  prompt?: string
  deleted?: boolean
  reason?: string
  job_id?: string | null
  /** media-generation/nsfw-blur's verdict (absent from a daemon before it). */
  nsfw_verdict?: NsfwVerdict
  nsfw_reason?: string
}

/** A part's Details (`GET .../parts/:partId/details`): the parent's job record and media views. */
export interface PartDetails {
  job: {
    id: string
    mode: GenerationMode
    requested: Record<string, unknown>
    resolved: Record<string, unknown>
    workflow: { name: string; version: string | number }
    ignored_fields: string[]
  }
  media: MediaRecord[]
}

/** The turn frames a reply's generations add (plan section 5). */
export interface PartAddedFrame {
  partId: string
  jobId: string | null
  origin: 'forced' | 'tool'
  state: string
  refusal?: GenerationRefusalWire | null
}

export interface PartDoneFrame {
  partId: string
  jobId: string | null
  state: string
  mediaItems?: GenerationMediaItem[]
  category?: string
  reason?: string
}

export type WaitingFrame = { count: number } | { reloading: true; model: string }
