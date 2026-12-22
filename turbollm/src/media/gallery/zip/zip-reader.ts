// Reads an untrusted zip archive from a file (MGGL-C-106, MGGL-C-109): its central directory first, with every
// declared size known before anything is unpacked, then one entry at a time as a stream, stored or deflated. Zip64
// records are honoured. Nothing here trusts a declared size: the caller counts the bytes an entry actually gives.
import { createReadStream } from 'node:fs'
import { type FileHandle, open } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { createInflateRaw } from 'node:zlib'

export interface ZipEntry {
  name: string
  method: number
  compressedBytes: number
  /** As the directory declares it; may lie. */
  declaredBytes: number
  localOffset: number
}

export class ZipFormatError extends Error {}

const END_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const ZIP64_END_SIGNATURE = 0x06064b50
const END_SEARCH = 22 + 0xffff
/** The most a central directory may hold before it is not read: far past 1000 entries of sane names. */
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024
const STORED = 0
const DEFLATED = 8

/** The central directory of the archive at `path`, whose size is `fileBytes`. */
export async function readDirectory(path: string, fileBytes: number): Promise<ZipEntry[]> {
  const handle = await open(path, 'r')
  try {
    const { offset, length, count } = await directoryPlace(handle, fileBytes)
    if (length > MAX_DIRECTORY_BYTES || offset + length > fileBytes) throw new ZipFormatError('the central directory does not fit the file')
    return parseDirectory(await readAt(handle, offset, length), count)
  } finally {
    await handle.close()
  }
}

/** The bytes of one entry as it unpacks; `undefined` for a compression method other than stored or deflated. */
export async function openEntry(path: string, entry: ZipEntry): Promise<Readable | undefined> {
  if (entry.method !== STORED && entry.method !== DEFLATED) return undefined
  const handle = await open(path, 'r')
  let start: number
  try {
    const local = await readAt(handle, entry.localOffset, 30)
    if (local.length < 30 || local.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new ZipFormatError(`entry ${entry.name} has no local header`)
    start = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
  } finally {
    await handle.close()
  }
  if (entry.compressedBytes === 0) return Readable.from([])
  const raw = createReadStream(path, { start, end: start + entry.compressedBytes - 1 })
  return entry.method === STORED ? raw : (raw.compose(createInflateRaw()) as unknown as Readable)
}

async function directoryPlace(handle: FileHandle, fileBytes: number): Promise<{ offset: number; length: number; count: number }> {
  const tailStart = Math.max(0, fileBytes - END_SEARCH)
  const tail = await readAt(handle, tailStart, fileBytes - tailStart)
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0 || end + 22 > tail.length || tail.readUInt32LE(end) !== END_SIGNATURE) throw new ZipFormatError('no end of central directory record')
  const count = tail.readUInt16LE(end + 10)
  const length = tail.readUInt32LE(end + 12)
  const offset = tail.readUInt32LE(end + 16)
  if (count !== 0xffff && length !== 0xffffffff && offset !== 0xffffffff) return { offset, length, count }
  const locatorAt = tailStart + end - 20
  const locator = await readAt(handle, locatorAt, 20)
  if (locatorAt < 0 || locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) throw new ZipFormatError('a Zip64 end record is needed but has no locator')
  const record = await readAt(handle, Number(locator.readBigUInt64LE(8)), 56)
  if (record.length < 56 || record.readUInt32LE(0) !== ZIP64_END_SIGNATURE) throw new ZipFormatError('the Zip64 end record is missing')
  return { count: Number(record.readBigUInt64LE(32)), length: Number(record.readBigUInt64LE(40)), offset: Number(record.readBigUInt64LE(48)) }
}

function parseDirectory(bytes: Buffer, count: number): ZipEntry[] {
  const entries: ZipEntry[] = []
  let at = 0
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new ZipFormatError(`central directory record ${n} is malformed`)
    const nameLength = bytes.readUInt16LE(at + 28)
    const extraLength = bytes.readUInt16LE(at + 30)
    const commentLength = bytes.readUInt16LE(at + 32)
    if (at + 46 + nameLength + extraLength > bytes.length) throw new ZipFormatError(`central directory record ${n} runs past the directory`)
    const extra = bytes.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength)
    entries.push(entryOf(bytes, at, extra, bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8')))
    at += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function entryOf(bytes: Buffer, at: number, extra: Buffer, name: string): ZipEntry {
  const wide = zip64Fields(extra)
  const pick = (value: number) => (value === 0xffffffff ? Number(wide.shift() ?? BigInt(value)) : value)
  const declaredBytes = pick(bytes.readUInt32LE(at + 24))
  const compressedBytes = pick(bytes.readUInt32LE(at + 20))
  const localOffset = pick(bytes.readUInt32LE(at + 42))
  return { name, method: bytes.readUInt16LE(at + 10), compressedBytes, declaredBytes, localOffset }
}

function zip64Fields(extra: Buffer): bigint[] {
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(at)
    const size = extra.readUInt16LE(at + 2)
    if (id === 0x0001) {
      const values: bigint[] = []
      for (let v = at + 4; v + 8 <= Math.min(extra.length, at + 4 + size); v += 8) values.push(extra.readBigUInt64LE(v))
      return values
    }
    at += 4 + size
  }
  return []
}

async function readAt(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(Math.max(0, length))
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
  return buffer.subarray(0, bytesRead)
}
