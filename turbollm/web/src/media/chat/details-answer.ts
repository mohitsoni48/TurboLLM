// A part's Details answer, checked before anything reads it (MGCH-C-038.3, MGCH-C-038.4, MGCH-C-094, MGCH-C-104): the
// read's body is `unknown` until it holds the parent's job record and the part's media records, and what Details shows
// is taken from them. A body of any other shape is refused, so the card shows its inline error instead of failing.
import type { DetailsJobRecord, DetailsMediaRecord, PartDetailsAnswer } from '@contract/media-chat'

export type { PartDetailsAnswer }

/** What the Details area shows, before its numbers are put in the browser's format. */
export interface ShownDetails {
  /** The string key of the mode's name. */
  mode: 'mgch.panel.mode_image' | 'mgch.panel.mode_video'
  prompt: unknown
  negativePrompt: unknown
  size: { width: unknown; height: unknown }
  /** The job's length, for video only. */
  lengthS: unknown
  /** Each media item's duration, for video only. */
  durationsS: unknown[] | null
  seed: unknown
  steps: unknown
  workflow: { name: unknown; version: unknown }
  ignoredFields: string[]
}

const VIDEO_MODES = new Set(['text_to_video', 'image_to_video'])

/** The `{ job, media }` answer `body` holds, or null when it does not hold one. */
export function readDetailsAnswer(body: unknown): PartDetailsAnswer | null {
  if (!isObject(body) || !isJobRecord(body.job) || !Array.isArray(body.media)) return null
  if (!body.media.every(isMediaRecord)) return null
  return { job: body.job, media: body.media }
}

export function shownDetails({ job, media }: PartDetailsAnswer): ShownDetails {
  const video = VIDEO_MODES.has(job.mode)
  const { requested, resolved } = job
  return {
    mode: video ? 'mgch.panel.mode_video' : 'mgch.panel.mode_image',
    prompt: requested.prompt,
    negativePrompt: requested.negative_prompt ?? null,
    size: { width: resolved.width, height: resolved.height },
    lengthS: video ? resolved.length_s : null,
    durationsS: video ? media.map((item) => item.duration_s) : null,
    seed: resolved.seed,
    steps: resolved.steps,
    workflow: { name: job.workflow?.name, version: job.workflow?.version },
    ignoredFields: job.ignored_fields,
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isJobRecord(value: unknown): value is DetailsJobRecord {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.mode === 'string' &&
    isObject(value.requested) &&
    isObject(value.resolved) &&
    isObject(value.workflow) &&
    Array.isArray(value.ignored_fields)
  )
}

function isMediaRecord(value: unknown): value is DetailsMediaRecord {
  return isObject(value) && 'id' in value && 'media_type' in value
}
