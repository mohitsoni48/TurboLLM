// The thumbnail probe (checks.md, Harness): reads a thumbnail response as served to the grid, its picture format and
// pixel dimensions from the header bytes, and every metadata chunk, segment or box it carries (PNG text chunks, JPEG
// APP1 to APP15 and comment segments, WebP EXIF and XMP chunks).

export interface ProbedPicture {
  format: 'png' | 'jpeg' | 'webp' | 'unknown'
  width: number
  height: number
  /** Names of metadata containers found (`tEXt`, `APP1`, `COM`, `EXIF`, ...). */
  metadata: string[]
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_TEXT_CHUNKS = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf'])

export function probePicture(bytes: Buffer): ProbedPicture {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return probePng(bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return probeJpeg(bytes)
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return probeWebp(bytes)
  return { format: 'unknown', width: 0, height: 0, metadata: [] }
}

function probePng(bytes: Buffer): ProbedPicture {
  const metadata: string[] = []
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = bytes.readUInt32BE(at)
    const type = bytes.subarray(at + 4, at + 8).toString('latin1')
    if (PNG_TEXT_CHUNKS.has(type)) metadata.push(type)
    at += 12 + length
  }
  return { format: 'png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), metadata }
}

function probeJpeg(bytes: Buffer): ProbedPicture {
  const metadata: string[] = []
  let width = 0
  let height = 0
  for (let at = 2; at + 4 <= bytes.length; ) {
    if (bytes[at] !== 0xff) break
    const marker = bytes[at + 1]
    if (marker === 0xd9 || marker === 0xda) break
    const length = bytes.readUInt16BE(at + 2)
    if (marker >= 0xe1 && marker <= 0xef) metadata.push(`APP${marker - 0xe0}`)
    if (marker === 0xfe) metadata.push('COM')
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      height = bytes.readUInt16BE(at + 5)
      width = bytes.readUInt16BE(at + 7)
    }
    at += 2 + length
  }
  return { format: 'jpeg', width, height, metadata }
}

function probeWebp(bytes: Buffer): ProbedPicture {
  const metadata: string[] = []
  let width = 0
  let height = 0
  for (let at = 12; at + 8 <= bytes.length; ) {
    const type = bytes.subarray(at, at + 4).toString('latin1')
    const length = bytes.readUInt32LE(at + 4)
    const body = at + 8
    if (type === 'EXIF' || type === 'XMP ') metadata.push(type.trim())
    if (type === 'VP8X') {
      width = 1 + bytes.readUIntLE(body + 4, 3)
      height = 1 + bytes.readUIntLE(body + 7, 3)
    } else if (type === 'VP8 ' && width === 0) {
      width = bytes.readUInt16LE(body + 6) & 0x3fff
      height = bytes.readUInt16LE(body + 8) & 0x3fff
    } else if (type === 'VP8L' && width === 0) {
      const bits = bytes.readUInt32LE(body + 1)
      width = (bits & 0x3fff) + 1
      height = ((bits >> 14) & 0x3fff) + 1
    }
    at = body + length + (length % 2)
  }
  return { format: 'webp', width, height, metadata }
}
