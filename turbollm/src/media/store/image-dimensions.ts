// Width and height of a PNG, JPEG, WebP or GIF, read from its header structures through a positional reader, so a
// stored file is never loaded whole and an input image's padding (JPEG comments, WebP chunks) is skipped, not read.

/** Reads up to `length` bytes at `offset`; fewer at the end of the data. */
export type ByteReader = (offset: number, length: number) => Promise<Uint8Array>

export interface Dimensions {
  width: number
  height: number
}

/** A reader over bytes already in memory. */
export function bufferReader(bytes: Uint8Array): ByteReader {
  return (offset, length) => Promise.resolve(bytes.subarray(offset, offset + length))
}

/** The dimensions of an image of sniffed type `type`, or null when the type has none or the header is unreadable. */
export async function imageDimensions(type: string, read: ByteReader): Promise<Dimensions | null> {
  if (type === 'image/png') return pngDimensions(read)
  if (type === 'image/gif') return gifDimensions(read)
  if (type === 'image/jpeg') return jpegDimensions(read)
  if (type === 'image/webp') return webpDimensions(read)
  return null
}

async function pngDimensions(read: ByteReader): Promise<Dimensions | null> {
  const head = view(await read(16, 8), 8)
  if (!head) return null
  return { width: head.getUint32(0), height: head.getUint32(4) }
}

async function gifDimensions(read: ByteReader): Promise<Dimensions | null> {
  const head = view(await read(6, 4), 4)
  if (!head) return null
  return { width: head.getUint16(0, true), height: head.getUint16(2, true) }
}

/** Start-of-frame markers (baseline, extended, progressive, lossless and their arithmetic variants). */
const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])

async function jpegDimensions(read: ByteReader): Promise<Dimensions | null> {
  let offset = 2
  for (;;) {
    const marker = await read(offset, 4)
    if (marker.length < 4 || marker[0] !== 0xff) return null
    const code = marker[1]
    if (code === 0xd9 || code === 0xda) return null
    const length = (marker[2] << 8) | marker[3]
    if (SOF_MARKERS.has(code)) {
      const frame = view(await read(offset + 5, 4), 4)
      return frame ? { height: frame.getUint16(0), width: frame.getUint16(2) } : null
    }
    if (length < 2) return null
    offset += 2 + length
  }
}

async function webpDimensions(read: ByteReader): Promise<Dimensions | null> {
  const chunk = await read(12, 8)
  if (chunk.length < 8) return null
  const fourcc = String.fromCharCode(...chunk.subarray(0, 4))
  if (fourcc === 'VP8X') {
    const canvas = await read(24, 6)
    if (canvas.length < 6) return null
    return { width: 1 + uint24(canvas, 0), height: 1 + uint24(canvas, 3) }
  }
  if (fourcc === 'VP8L') {
    const bits = await read(21, 4)
    if (bits.length < 4) return null
    const packed = bits[0] | (bits[1] << 8) | (bits[2] << 16) | (bits[3] << 24)
    return { width: 1 + (packed & 0x3fff), height: 1 + ((packed >>> 14) & 0x3fff) }
  }
  if (fourcc === 'VP8 ') {
    const frame = view(await read(26, 4), 4)
    if (!frame) return null
    return { width: frame.getUint16(0, true) & 0x3fff, height: frame.getUint16(2, true) & 0x3fff }
  }
  return null
}

function uint24(bytes: Uint8Array, at: number): number {
  return bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)
}

/** A view of `bytes`, or null when fewer than `need` bytes were read (a cut-off header). */
function view(bytes: Uint8Array, need: number): DataView | null {
  return bytes.length < need ? null : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}
