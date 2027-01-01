// A picture for flow:chef-reply-length-vision (CHEF-C-097.13): an RGB PNG of seeded noise, so it does not compress and
// its base64 text is about a megabyte. A prompt estimate that counted the picture's encoded bytes as text would then
// put the request far above the ceiling's window share, which the check's negative control needs.
import { crc32, deflateSync } from 'node:zlib'

/** A `data:image/png;base64,...` URL of a `width` by `height` picture of noise from a fixed seed. */
export function noisyPngDataUrl(width: number, height: number): string {
  const png = Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', header(width, height)), pngChunk('IDAT', deflateSync(noiseRows(width, height))), pngChunk('IEND', Buffer.alloc(0))])
  return `data:image/png;base64,${png.toString('base64')}`
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const RGB_COLOUR_TYPE = 2

function header(width: number, height: number): Buffer {
  const out = Buffer.alloc(13)
  out.writeUInt32BE(width, 0)
  out.writeUInt32BE(height, 4)
  out[8] = 8
  out[9] = RGB_COLOUR_TYPE
  return out
}

/** Each row is filter byte 0 then `width` RGB pixels from a linear congruential generator. */
function noiseRows(width: number, height: number): Buffer {
  const rowLength = 1 + width * 3
  const rows = Buffer.alloc(rowLength * height)
  let seed = 0x2f6b_1d3a
  for (let y = 0; y < height; y++) {
    for (let x = 1; x < rowLength; x++) {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0
      rows[y * rowLength + x] = seed >>> 24
    }
  }
  return rows
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(typed))
  return Buffer.concat([length, typed, crc])
}
