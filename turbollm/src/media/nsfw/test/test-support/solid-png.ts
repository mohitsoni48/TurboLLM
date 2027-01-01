// Solid-colour PNGs the fake classifier tells apart by colour (checks.md, Harness: it scores mean red / 254 and reads
// a frame's index from mean green / 12). A flow that must know which item the worker is judging gives each item its own
// red value, so the fake classifier's record names the item without the daemon telling it.
import { crc32, deflateSync } from 'node:zlib'
import type { MediaFile } from '../../../test/test-support/store-fixture'

const SIDE = 16
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** A 16 x 16 8-bit RGB PNG of one colour. */
export function solidPng(red: number, green = 0, blue = 0): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(SIDE, 0)
  header.writeUInt32BE(SIDE, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: SIDE }, () => [red, green, blue]).flat())])
  const rows = Buffer.concat(Array.from({ length: SIDE }, () => row))
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

/** A solid PNG as a file to register or to have the test backend output. */
export function solidImage(red: number, name = `red-${red}.png`): MediaFile {
  return { bytes: solidPng(red), filename: name, declaredType: 'image/png' }
}

/** The fake classifier's score of a solid frame of `red` (mean red / 254, capped at 1). */
export function fakeScore(red: number): number {
  return Math.min(1, red / 254)
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}
