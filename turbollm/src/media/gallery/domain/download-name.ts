// The download file name (`value:mggl.download.name`, MGGL-C-020.3, MGGL-C-104):
// `turbollm-{mode}-{yyyyMMdd-HHmmss}-{id8}.{ext}` from the record only, in the page's local time (SF-5); never prompt
// text or a name a backend gave the file.
import { mediaExtension } from './media-extension'

export interface DownloadNameInput {
  /** The record's mode ID; a record without one is named by its type word (SF-21). */
  mode: string | null
  created_utc: string
  utc_offset_minutes: number
  media_id: string
  content_type: string
}

export function downloadName(input: DownloadNameInput): string {
  const local = new Date(Date.parse(input.created_utc) + input.utc_offset_minutes * 60_000)
  const mode = input.mode ?? (input.content_type.startsWith('video/') ? 'video' : 'image')
  return `turbollm-${mode}-${stamp(local)}-${input.media_id.slice(0, 8)}.${mediaExtension(input.content_type)}`
}

/** `yyyyMMdd-HHmmss` of a time already moved to local, read as UTC. */
function stamp(local: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const date = `${local.getUTCFullYear()}${two(local.getUTCMonth() + 1)}${two(local.getUTCDate())}`
  return `${date}-${two(local.getUTCHours())}${two(local.getUTCMinutes())}${two(local.getUTCSeconds())}`
}
