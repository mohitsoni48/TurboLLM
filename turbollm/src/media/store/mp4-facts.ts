// Width, height and duration of an MP4 or QuickTime file (ISO base media file format), read from its `moov` box through
// a positional reader, so the file is never loaded whole and its media data (`mdat`, wherever it sits) is skipped: the
// duration from the movie header (`mvhd`), the size from the track header (`tkhd`) of the first video track.
import type { ByteReader } from './image-dimensions'
import type { VideoFacts } from './video-facts'

interface Box {
  type: string
  /** Where its content starts, after the header. */
  start: number
  end: number
}

/** How many boxes one level may hold before the file is treated as unreadable. */
const MAX_BOXES_PER_LEVEL = 4096
/** The track header's width field, from the start of its content: version 0 and version 1. */
const TKHD_WIDTH_AT = { 0: 76, 1: 88 } as const

export async function mp4Facts(read: ByteReader): Promise<VideoFacts | null> {
  const moov = (await childBoxes(read, 0, Number.POSITIVE_INFINITY)).find((box) => box.type === 'moov')
  if (!moov) return null
  const children = await childBoxes(read, moov.start, moov.end)
  const mvhd = children.find((box) => box.type === 'mvhd')
  for (const trak of children.filter((box) => box.type === 'trak')) {
    const size = await videoTrackSize(read, trak)
    if (size) return { ...size, durationS: mvhd ? await movieDuration(read, mvhd) : null }
  }
  return null
}

/** The boxes directly inside [start, end); a top-level walk ends where the file does. */
async function childBoxes(read: ByteReader, start: number, end: number): Promise<Box[]> {
  const boxes: Box[] = []
  let offset = start
  while (offset < end && boxes.length < MAX_BOXES_PER_LEVEL) {
    const box = await boxAt(read, offset, end)
    if (!box) break
    boxes.push(box)
    offset = box.end
  }
  return boxes
}

async function boxAt(read: ByteReader, offset: number, parentEnd: number): Promise<Box | null> {
  const head = await read(offset, 16)
  if (head.length < 8) return null
  const bytes = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const type = String.fromCharCode(...head.subarray(4, 8))
  const size = bytes.getUint32(0)
  if (size === 1) {
    if (head.length < 16) return null
    // A size no file can have is a damaged header: positions past the safe integers cannot be read.
    const end = offset + Number(bytes.getBigUint64(8))
    return end >= offset + 16 && Number.isSafeInteger(end) ? { type, start: offset + 16, end } : null
  }
  if (size === 0) return { type, start: offset + 8, end: parentEnd }
  return size >= 8 ? { type, start: offset + 8, end: offset + size } : null
}

async function videoTrackSize(read: ByteReader, trak: Box): Promise<{ width: number; height: number } | null> {
  const parts = await childBoxes(read, trak.start, trak.end)
  const mdia = parts.find((box) => box.type === 'mdia')
  const tkhd = parts.find((box) => box.type === 'tkhd')
  if (!mdia || !tkhd || (await handlerOf(read, mdia)) !== 'vide') return null
  const version = (await read(tkhd.start, 1))[0]
  if (version !== 0 && version !== 1) return null
  const size = await read(tkhd.start + TKHD_WIDTH_AT[version], 8)
  if (size.length < 8) return null
  const fixed = new DataView(size.buffer, size.byteOffset, 8)
  // 16.16 fixed point.
  return { width: Math.round(fixed.getUint32(0) / 65536), height: Math.round(fixed.getUint32(4) / 65536) }
}

/** The handler type (`vide`, `soun`, ...) of a media box. */
async function handlerOf(read: ByteReader, mdia: Box): Promise<string | null> {
  const hdlr = (await childBoxes(read, mdia.start, mdia.end)).find((box) => box.type === 'hdlr')
  if (!hdlr) return null
  const handler = await read(hdlr.start + 8, 4)
  return handler.length < 4 ? null : String.fromCharCode(...handler)
}

/** The movie's duration in seconds, or null when the header gives none. */
async function movieDuration(read: ByteReader, mvhd: Box): Promise<number | null> {
  const head = await read(mvhd.start, 32)
  if (head.length < 32) return null
  const fields = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const isVersion1 = head[0] === 1
  const timescale = fields.getUint32(isVersion1 ? 20 : 12)
  const duration = isVersion1 ? Number(fields.getBigUint64(24)) : fields.getUint32(16)
  return timescale > 0 && duration > 0 ? duration / timescale : null
}
