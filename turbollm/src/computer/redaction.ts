// Removes every exact copy of a value typed into a sensitive field, and covers sensitive fields in saved pictures.
import { deflateSync, inflateSync } from 'node:zlib'

export const REDACTED = '[hidden]'

export function redactText(text: string, typed: readonly string[]): string {
  // Longest first, so a value inside another one does not leave the rest of it behind.
  return [...typed].filter(Boolean).sort((a, b) => b.length - a.length)
    .reduce((out, value) => out.replaceAll(value, REDACTED), text)
}

export function redactRun<T extends Record<string, string>>(fields: T, typed: readonly string[]): T {
  return Object.fromEntries(Object.entries(fields).map(([name, text]) => [name, redactText(text, typed)])) as T
}

// ── Saved pictures ─────────────────────────────────────────────────────────────────────────────────────────────
// Sensitive fields are painted over on the picture itself, after it is taken: nothing is changed in the page, so
// there is nothing the page's scripts can notice or undo.

/** An area of a picture, in its own pixels. */
export interface Area {
  left: number
  top: number
  right: number
  bottom: number
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data])
  let crc = 0xffffffff
  for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8)
  const framed = Buffer.alloc(body.length + 8)
  framed.writeUInt32BE(data.length, 0)
  body.copy(framed, 4)
  framed.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4)
  return framed
}

interface Picture {
  width: number
  height: number
  /** Bytes of one pixel. */
  depth: number
  pixels: Buffer
}

function predicted(filter: number, left: number, up: number, corner: number): number {
  if (filter === 1) return left
  if (filter === 2) return up
  if (filter === 3) return (left + up) >> 1
  if (filter !== 4) return 0
  const p = left + up - corner
  const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)]
  if (a <= b && a <= c) return left
  return b <= c ? up : corner
}

function unfiltered(data: Buffer, width: number, height: number, depth: number): Buffer {
  const stride = width * depth
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = data[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const left = x >= depth ? pixels[at - depth] : 0
      const up = y > 0 ? pixels[at - stride] : 0
      const corner = x >= depth && y > 0 ? pixels[at - stride - depth] : 0
      pixels[at] = (data[y * (stride + 1) + 1 + x] + predicted(filter, left, up, corner)) & 255
    }
  }
  return pixels
}

/** The PNG the browser makes: 8 bits a channel, RGB or RGBA, not interlaced. Null for anything else. */
function decode(png: Buffer): Picture | null {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) return null
  const data: Buffer[] = []
  let header: Buffer | null = null
  for (let at = 8; at + 8 <= png.length; ) {
    const length = png.readUInt32BE(at)
    const type = png.toString('latin1', at + 4, at + 8)
    if (type === 'IHDR') header = png.subarray(at + 8, at + 8 + length)
    if (type === 'IDAT') data.push(png.subarray(at + 8, at + 8 + length))
    at += length + 12
  }
  if (!header || header[8] !== 8 || (header[9] !== 2 && header[9] !== 6) || header[12] !== 0) return null
  const [width, height, depth] = [header.readUInt32BE(0), header.readUInt32BE(4), header[9] === 2 ? 3 : 4]
  return { width, height, depth, pixels: unfiltered(inflateSync(Buffer.concat(data)), width, height, depth) }
}

function encode({ width, height, depth, pixels }: Picture): Uint8Array {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, depth === 3 ? 2 : 6, 0, 0, 0], 8)
  const stride = width * depth
  const rows = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  return new Uint8Array(Buffer.concat([
    PNG_SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]))
}

function paint({ width, height, depth, pixels }: Picture, area: Area): void {
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value))
  const [left, right] = [clamp(Math.floor(area.left), width), clamp(Math.ceil(area.right), width)]
  for (let y = clamp(Math.floor(area.top), height); y < clamp(Math.ceil(area.bottom), height); y++) {
    for (let x = left; x < right; x++) {
      const at = (y * width + x) * depth
      pixels.fill(0, at, at + 3)
      if (depth === 4) pixels[at + 3] = 255
    }
  }
}

export function pictureWidth(png: Uint8Array): number {
  return Buffer.from(png).readUInt32BE(16)
}

/** The picture with the areas black; all of it when where to paint is not known. A picture that cannot be read is
 *  replaced by a black dot. */
export function blackOut(png: Uint8Array, areas: readonly Area[] | 'all'): Uint8Array {
  if (areas !== 'all' && areas.length === 0) return png
  const picture = decode(Buffer.from(png)) ?? { width: 1, height: 1, depth: 3, pixels: Buffer.alloc(3) }
  for (const area of areas === 'all' ? [{ left: 0, top: 0, right: picture.width, bottom: picture.height }] : areas) {
    paint(picture, area)
  }
  return encode(picture)
}
