// Input images built at run time for the submission checks (contract:mgen-submit-validation,
// contract:mgen-untrusted-input-image): decodable PNG, JPEG and WebP files of a given size in pixels, padded with
// ancillary data to an exact byte size, so a limit is met or missed by exactly one byte or one pixel.
import { crc32, deflateSync } from 'node:zlib'
import type { InputImage } from './contract-client'
import { fixtureBytes } from './vectors'

/** A vector's `input_image` descriptor (vectors/mgen_submission.json). */
export interface InputImageDescriptor {
  content_type: string
  bytes: number
  width: number
  height: number
}

/** The file a vector's descriptor stands for, declared as the descriptor's type (or PNG for content that is none). */
export function inputImageFor(descriptor: InputImageDescriptor): InputImage {
  const { content_type: type, width, height, bytes } = descriptor
  if (type === 'image/png') return asInput(pngImage(width, height, bytes), 'input.png', type)
  if (type === 'image/jpeg') return asInput(jpegImage(width, height, bytes), 'input.jpg', type)
  if (type === 'image/webp') return asInput(webpImage(width, height, bytes), 'input.webp', type)
  if (type === 'image/gif') return asInput(fixtureBytes('input-gif-named.png'), 'input-gif-named.png', 'image/png')
  return asInput(fixtureBytes('output-text-named.png'), 'output-text-named.png', 'image/png')
}

export function asInput(bytes: Uint8Array, filename: string, declaredType: string): InputImage {
  return { bytes, filename, declaredType }
}

/** An 8-bit greyscale PNG of `width` x `height`, padded with a tEXt chunk to exactly `totalBytes` when given. */
export function pngImage(width: number, height: number, totalBytes?: number): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  const rows = Buffer.alloc((width + 1) * height)
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const body = [signature, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows))]
  const end = pngChunk('IEND', Buffer.alloc(0))
  const unpadded = Buffer.concat([...body, end])
  if (totalBytes === undefined) return unpadded
  const keyword = Buffer.from('Comment\0', 'latin1')
  const fill = totalBytes - unpadded.length - 12 - keyword.length
  if (fill < 0) throw new Error(`a ${width}x${height} PNG needs more than ${totalBytes} bytes`)
  return Buffer.concat([...body, pngChunk('tEXt', Buffer.concat([keyword, Buffer.alloc(fill, 0x20)])), end])
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

/** A baseline greyscale JPEG of a flat mid-grey: one-symbol Huffman tables make every 8x8 block two zero bits.
 *  Padded with comment segments to exactly `totalBytes` when given. */
export function jpegImage(width: number, height: number, totalBytes?: number): Buffer {
  const quant = segment(0xdb, Buffer.concat([Buffer.from([0x00]), Buffer.alloc(64, 1)]))
  const frame = Buffer.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0])
  const oneSymbolTable = (classAndId: number) => segment(0xc4, Buffer.from([classAndId, 1, ...Array(15).fill(0), 0x00]))
  const scanHeader = segment(0xda, Buffer.from([1, 1, 0x00, 0, 63, 0]))
  const bits = Math.ceil(width / 8) * Math.ceil(height / 8) * 2
  const scan = Buffer.alloc(Math.ceil(bits / 8))
  if (bits % 8 !== 0) scan[scan.length - 1] = 0xff >> (bits % 8)
  const parts = [quant, segment(0xc0, frame), oneSymbolTable(0x00), oneSymbolTable(0x10), scanHeader, scan]
  const start = Buffer.from([0xff, 0xd8])
  const end = Buffer.from([0xff, 0xd9])
  const unpadded = 4 + parts.reduce((sum, part) => sum + part.length, 0)
  const padding = totalBytes === undefined ? [] : commentSegments(totalBytes - unpadded)
  return Buffer.concat([start, ...padding, ...parts, end])
}

function segment(marker: number, data: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0])
  head.writeUInt16BE(data.length + 2, 2)
  return Buffer.concat([head, data])
}

/** Comment segments (4 to 65537 bytes each) adding exactly `bytes`. */
function commentSegments(bytes: number): Buffer[] {
  if (bytes < 0 || (bytes > 0 && bytes < 4)) throw new Error(`cannot pad a JPEG by ${bytes} bytes`)
  const segments: Buffer[] = []
  let remaining = bytes
  while (remaining > 0) {
    let size = Math.min(remaining, 65_537)
    if (remaining - size > 0 && remaining - size < 4) size -= 4
    segments.push(segment(0xfe, Buffer.alloc(size - 4, 0x20)))
    remaining -= size
  }
  return segments
}

/** A lossless WebP (VP8L) of one opaque black colour: five one-symbol prefix codes make every pixel zero bits.
 *  Padded with an unknown chunk of the extended format to exactly `totalBytes` (even) when given. */
export function webpImage(width: number, height: number, totalBytes?: number): Buffer {
  const lossless = riffChunk('VP8L', losslessBitstream(width, height))
  if (totalBytes === undefined) return riff([lossless])
  const canvas = Buffer.alloc(10)
  canvas.writeUIntLE(width - 1, 4, 3)
  canvas.writeUIntLE(height - 1, 7, 3)
  const extended = riffChunk('VP8X', canvas)
  const fill = totalBytes - 12 - extended.length - lossless.length - 8
  if (fill < 0 || fill % 2 !== 0) throw new Error(`cannot pad a ${width}x${height} WebP to ${totalBytes} bytes`)
  return riff([extended, lossless, riffChunk('XPAD', Buffer.alloc(fill))])
}

function losslessBitstream(width: number, height: number): Buffer {
  const bits: number[] = []
  const put = (value: number, count: number) => {
    for (let i = 0; i < count; i++) bits.push((value >> i) & 1)
  }
  put(0x2f, 8)
  put(width - 1, 14)
  put(height - 1, 14)
  put(0, 1 + 3 + 1 + 1 + 1)
  const oneSymbolCode = (symbol: number) => {
    put(1, 1)
    put(0, 1)
    put(symbol > 1 ? 1 : 0, 1)
    put(symbol, symbol > 1 ? 8 : 1)
  }
  for (const symbol of [0, 0, 0, 255, 0]) oneSymbolCode(symbol)
  const out = Buffer.alloc(Math.ceil(bits.length / 8))
  bits.forEach((bit, i) => {
    out[i >> 3] |= bit << (i & 7)
  })
  return out
}

function riffChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.write(type, 0, 'latin1')
  head.writeUInt32LE(data.length, 4)
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)])
}

function riff(chunks: Buffer[]): Buffer {
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...chunks])
  const head = Buffer.alloc(8)
  head.write('RIFF', 0, 'latin1')
  head.writeUInt32LE(body.length, 4)
  return Buffer.concat([head, body])
}
