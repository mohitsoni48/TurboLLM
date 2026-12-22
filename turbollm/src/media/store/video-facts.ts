// Width, height and duration of a stored video (MGEN-C-050.3, MGEN-C-108), read from its container's headers by the
// daemon itself: no external probe program is needed.
import type { ByteReader } from './image-dimensions'
import { mp4Facts } from './mp4-facts'
import { webmFacts } from './webm-facts'

export interface VideoFacts {
  width: number
  height: number
  /** Null when the container gives no duration (a live or cut-off recording). */
  durationS: number | null
}

/** The facts of a video of sniffed type `type`, or null when it is no video or its headers are unreadable. */
export function videoFacts(type: string, read: ByteReader): Promise<VideoFacts | null> {
  if (type === 'video/mp4') return mp4Facts(read)
  if (type === 'video/webm') return webmFacts(read)
  return Promise.resolve(null)
}
