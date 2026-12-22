// Width, height and duration of a WebM (Matroska) file, read from the segment's Info and Tracks elements through a
// positional reader, so the file is never loaded whole: the duration from Info (in TimecodeScale units), the size from
// the first video track's PixelWidth and PixelHeight. Clusters (the media data) are never entered.
import type { ByteReader } from './image-dimensions'
import type { VideoFacts } from './video-facts'

const ID = {
  ebml: 0x1a45dfa3,
  segment: 0x18538067,
  info: 0x1549a966,
  timecodeScale: 0x2ad7b1,
  duration: 0x4489,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  trackType: 0x83,
  video: 0xe0,
  pixelWidth: 0xb0,
  pixelHeight: 0xba,
  cluster: 0x1f43b675,
} as const

const VIDEO_TRACK = 1
const DEFAULT_TIMECODE_SCALE_NS = 1_000_000
/** How many elements one level may hold before the file is treated as unreadable. */
const MAX_ELEMENTS_PER_LEVEL = 4096

interface Element {
  id: number
  start: number
  end: number
}

export async function webmFacts(read: ByteReader): Promise<VideoFacts | null> {
  const top = await children(read, 0, Number.POSITIVE_INFINITY)
  const segment = top.find((element) => element.id === ID.segment)
  if (!segment) return null
  const parts = await children(read, segment.start, segment.end)
  const tracks = parts.find((element) => element.id === ID.tracks)
  const size = tracks ? await videoSize(read, tracks) : null
  if (!size) return null
  const info = parts.find((element) => element.id === ID.info)
  return { ...size, durationS: info ? await durationOf(read, info) : null }
}

/** The elements directly inside [start, end), up to the first cluster. */
async function children(read: ByteReader, start: number, end: number): Promise<Element[]> {
  const elements: Element[] = []
  let offset = start
  while (offset < end && elements.length < MAX_ELEMENTS_PER_LEVEL) {
    const element = await elementAt(read, offset, end)
    if (!element || element.id === ID.cluster) break
    elements.push(element)
    offset = element.end
  }
  return elements
}

async function elementAt(read: ByteReader, offset: number, parentEnd: number): Promise<Element | null> {
  const head = await read(offset, 12)
  const id = variableInt(head, 0, true)
  if (!id) return null
  const size = variableInt(head, id.length, false)
  if (!size) return null
  const start = offset + id.length + size.length
  if (size.isUnknown) return { id: id.value, start, end: parentEnd }
  // A size no file can have is a damaged header: positions past the safe integers cannot be read.
  return Number.isSafeInteger(start + size.value) ? { id: id.value, start, end: start + size.value } : null
}

/** An EBML variable-length integer at `at`: an element ID keeps its length marker, a size drops it. */
function variableInt(bytes: Uint8Array, at: number, keepsMarker: boolean): { value: number; length: number; isUnknown: boolean } | null {
  const first = bytes[at]
  if (first === undefined || first === 0) return null
  const length = Math.clz32(first) - 23
  if (length > 8 || at + length > bytes.length) return null
  let value = keepsMarker ? first : first & (0xff >> length)
  let isUnknown = value === 0xff >> length
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[at + i]
    isUnknown &&= bytes[at + i] === 0xff
  }
  return { value, length, isUnknown: !keepsMarker && isUnknown }
}

async function videoSize(read: ByteReader, tracks: Element): Promise<{ width: number; height: number } | null> {
  for (const entry of (await children(read, tracks.start, tracks.end)).filter((element) => element.id === ID.trackEntry)) {
    const fields = await children(read, entry.start, entry.end)
    const type = fields.find((element) => element.id === ID.trackType)
    const video = fields.find((element) => element.id === ID.video)
    if (!type || !video || (await unsignedOf(read, type)) !== VIDEO_TRACK) continue
    const pixels = await children(read, video.start, video.end)
    const width = pixels.find((element) => element.id === ID.pixelWidth)
    const height = pixels.find((element) => element.id === ID.pixelHeight)
    if (width && height) return { width: await unsignedOf(read, width), height: await unsignedOf(read, height) }
  }
  return null
}

async function durationOf(read: ByteReader, info: Element): Promise<number | null> {
  const fields = await children(read, info.start, info.end)
  const duration = fields.find((element) => element.id === ID.duration)
  if (!duration) return null
  const scale = fields.find((element) => element.id === ID.timecodeScale)
  const scaleNs = scale ? await unsignedOf(read, scale) : DEFAULT_TIMECODE_SCALE_NS
  const ticks = await floatOf(read, duration)
  return ticks !== null && ticks > 0 ? (ticks * scaleNs) / 1e9 : null
}

async function unsignedOf(read: ByteReader, element: Element): Promise<number> {
  const bytes = await read(element.start, Math.min(8, element.end - element.start))
  return bytes.reduce((value, byte) => value * 256 + byte, 0)
}

async function floatOf(read: ByteReader, element: Element): Promise<number | null> {
  const length = element.end - element.start
  if (length !== 4 && length !== 8) return null
  const bytes = await read(element.start, length)
  if (bytes.length < length) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, length)
  return length === 4 ? view.getFloat32(0) : view.getFloat64(0)
}
