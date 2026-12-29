// Writes a stored zip archive to the layout of zip-layout.ts as a stream (MGGL-C-105): each entry's local header, its
// bytes as they are read (their CRC counted on the way), its data descriptor, then the central directory. No entry
// is compressed, nothing is held in memory but one chunk, and the stream fails if an entry's source does not give
// exactly the bytes the layout planned.
import { Readable } from 'node:stream'
import { crc32 } from '../../../engines/zip-reader'
import { type ArchiveLayout, type EntryLayout, MAX16, MAX32 } from './zip-layout'

/** UTF-8 names, sizes and CRC in the data descriptor. */
const FLAGS = 0x0808
const VERSION_20 = 20
const VERSION_45 = 45

export interface EntrySource {
  /** The entry's bytes, read when the writer reaches it. */
  open(): Promise<AsyncIterable<Uint8Array>> | AsyncIterable<Uint8Array> | Iterable<Uint8Array>
}

export class ArchiveSizeError extends Error {
  constructor(name: string, planned: number, actual: number) {
    super(`archive entry ${name} gave ${actual} bytes, ${planned} were planned`)
  }
}

/** The archive as a stream; `sources[i]` gives the bytes of `layout.entries[i]`. `modified` dates every entry. */
export function archiveStream(layout: ArchiveLayout, sources: readonly EntrySource[], modified: Date): Readable {
  return Readable.from(archiveChunks(layout, sources, dosTime(modified)), { objectMode: false })
}

async function* archiveChunks(layout: ArchiveLayout, sources: readonly EntrySource[], time: DosTime): AsyncGenerator<Buffer> {
  const crcs: number[] = []
  for (const [index, entry] of layout.entries.entries()) {
    yield localHeader(entry, time)
    let crc = 0
    let sent = 0
    for await (const chunk of await sources[index].open()) {
      sent += chunk.length
      if (sent > entry.bytes) throw new ArchiveSizeError(entry.name, entry.bytes, sent)
      crc = crc32(chunk, crc)
      yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length)
    }
    if (sent !== entry.bytes) throw new ArchiveSizeError(entry.name, entry.bytes, sent)
    crcs.push(crc)
    yield descriptor(entry, crc)
  }
  yield Buffer.concat(layout.entries.map((entry, index) => centralRecord(entry, crcs[index], time)))
  yield endRecords(layout)
}

interface DosTime {
  time: number
  date: number
}

function dosTime(at: Date): DosTime {
  const year = Math.max(1980, at.getUTCFullYear())
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  }
}

function localHeader(entry: EntryLayout, time: DosTime): Buffer {
  const header = Buffer.alloc(entry.localLength)
  header.writeUInt32LE(0x04034b50, 0)
  header.writeUInt16LE(entry.sizes64 ? VERSION_45 : VERSION_20, 4)
  header.writeUInt16LE(FLAGS, 6)
  header.writeUInt16LE(0, 8)
  header.writeUInt16LE(time.time, 10)
  header.writeUInt16LE(time.date, 12)
  header.writeUInt32LE(0, 14)
  header.writeUInt32LE(entry.sizes64 ? MAX32 : entry.bytes, 18)
  header.writeUInt32LE(entry.sizes64 ? MAX32 : entry.bytes, 22)
  header.writeUInt16LE(entry.nameBytes.length, 26)
  header.writeUInt16LE(entry.sizes64 ? 20 : 0, 28)
  entry.nameBytes.copy(header, 30)
  if (entry.sizes64) {
    const at = 30 + entry.nameBytes.length
    header.writeUInt16LE(0x0001, at)
    header.writeUInt16LE(16, at + 2)
    header.writeBigUInt64LE(BigInt(entry.bytes), at + 4)
    header.writeBigUInt64LE(BigInt(entry.bytes), at + 12)
  }
  return header
}

function descriptor(entry: EntryLayout, crc: number): Buffer {
  const record = Buffer.alloc(entry.descriptorLength)
  record.writeUInt32LE(0x08074b50, 0)
  record.writeUInt32LE(crc >>> 0, 4)
  if (entry.sizes64) {
    record.writeBigUInt64LE(BigInt(entry.bytes), 8)
    record.writeBigUInt64LE(BigInt(entry.bytes), 16)
  } else {
    record.writeUInt32LE(entry.bytes, 8)
    record.writeUInt32LE(entry.bytes, 12)
  }
  return record
}

function centralRecord(entry: EntryLayout, crc: number, time: DosTime): Buffer {
  const record = Buffer.alloc(entry.centralLength)
  const zip64 = entry.sizes64 || entry.offset64
  record.writeUInt32LE(0x02014b50, 0)
  record.writeUInt16LE(zip64 ? VERSION_45 : VERSION_20, 4)
  record.writeUInt16LE(zip64 ? VERSION_45 : VERSION_20, 6)
  record.writeUInt16LE(FLAGS, 8)
  record.writeUInt16LE(0, 10)
  record.writeUInt16LE(time.time, 12)
  record.writeUInt16LE(time.date, 14)
  record.writeUInt32LE(crc >>> 0, 16)
  record.writeUInt32LE(entry.sizes64 ? MAX32 : entry.bytes, 20)
  record.writeUInt32LE(entry.sizes64 ? MAX32 : entry.bytes, 24)
  record.writeUInt16LE(entry.nameBytes.length, 28)
  record.writeUInt16LE(entry.centralLength - 46 - entry.nameBytes.length, 30)
  record.writeUInt32LE(entry.offset64 ? MAX32 : entry.offset, 42)
  entry.nameBytes.copy(record, 46)
  if (zip64) writeZip64Extra(record, 46 + entry.nameBytes.length, entry)
  return record
}

function writeZip64Extra(record: Buffer, at: number, entry: EntryLayout): void {
  record.writeUInt16LE(0x0001, at)
  record.writeUInt16LE(record.length - at - 4, at + 2)
  let field = at + 4
  if (entry.sizes64) {
    record.writeBigUInt64LE(BigInt(entry.bytes), field)
    record.writeBigUInt64LE(BigInt(entry.bytes), field + 8)
    field += 16
  }
  if (entry.offset64) record.writeBigUInt64LE(BigInt(entry.offset), field)
}

function endRecords(layout: ArchiveLayout): Buffer {
  const count = layout.entries.length
  const parts: Buffer[] = []
  if (layout.end64) {
    const record = Buffer.alloc(56)
    record.writeUInt32LE(0x06064b50, 0)
    record.writeBigUInt64LE(44n, 4)
    record.writeUInt16LE(VERSION_45, 12)
    record.writeUInt16LE(VERSION_45, 14)
    record.writeBigUInt64LE(BigInt(count), 24)
    record.writeBigUInt64LE(BigInt(count), 32)
    record.writeBigUInt64LE(BigInt(layout.centralLength), 40)
    record.writeBigUInt64LE(BigInt(layout.centralOffset), 48)
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeBigUInt64LE(BigInt(layout.centralOffset + layout.centralLength), 8)
    locator.writeUInt32LE(1, 16)
    parts.push(record, locator)
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Math.min(count, MAX16), 8)
  end.writeUInt16LE(Math.min(count, MAX16), 10)
  end.writeUInt32LE(Math.min(layout.centralLength, MAX32), 12)
  end.writeUInt32LE(layout.end64 ? MAX32 : layout.centralOffset, 16)
  parts.push(end)
  return Buffer.concat(parts)
}
