// A media item as the API answers it (MGEN-C-052, MGEN-C-054, MGEN-C-108): the record, or, once deleted, the deleted
// marker with the record's remaining details. Every record carries its NSFW verdict fields (MGNB-C-102).
import { verdictFields } from '../nsfw/domain/verdict'
import { fillString } from '../strings'
import type { MediaItem } from '../store/media-repository'

export function mediaView(item: MediaItem): Record<string, unknown> {
  return {
    id: item.id,
    origin: item.origin,
    job_id: item.jobId,
    mode: item.mode,
    resolved: item.resolved,
    prompt: item.prompt,
    workflow: item.workflow,
    media_type: item.mediaType,
    bytes: item.bytes,
    width: item.width,
    height: item.height,
    duration_s: item.durationS,
    created_at: item.createdAt,
    ...verdictFields(item.verdict),
  }
}

export function deletedView(item: MediaItem): Record<string, unknown> {
  return { ...mediaView(item), deleted: true, reason: fillString('mgen.media.deleted') }
}

/** The media notice of MGEN-C-057: the item ID and its origin reference only. */
export function noticeView(item: MediaItem): Record<string, unknown> {
  return { id: item.id, origin: item.origin }
}
