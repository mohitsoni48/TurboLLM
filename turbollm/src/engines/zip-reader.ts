// Pure-Node zip reader for the upload flow (zip-install.ts) and the release flow (download.ts): a central-directory
// parser with Zip64 support plus CRC-checked member unpacking. A leaf (import-cycles.test.ts): no relative imports.
// An archive is read from its file (DLSF-C-107): every cap is checked on the directory before any member is unpacked,
// and a member streams into its output file, capped at its declared size and CRC-checked as it streams. A Buffer
// archive reads the same way.
import { closeSync, createReadStream, createWriteStream, fstatSync, openSync, readSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, posix, resolve, sep } from 'node:path'
import { Readable, Transform, type TransformCallback } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import * as nodeZlib from 'node:zlib'

/** Declared uncompressed-size guards (zip-bomb class), checked before any member is unpacked. */
const MAX_ENTRY_UNCOMPRESSED = 2 * 1024 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED = 4 * 1024 * 1024 * 1024
const MAX_ENTRIES = 10_000
/** `value:dlsf.zip.max_link_bytes`: the longest link text read (DLSF-C-043); a longer link is dropped as dangling. */
export const MAX_LINK_BYTES = 4096
/** Compressed bytes read for one link's text at most: deflate needs a few over MAX_LINK_BYTES, more is padding. */
const MAX_LINK_COMPRESSED = 64 * 1024
const TAIL_BYTES = 22 + 0xffff

/** An archive in memory, or the path of an archive file. */
export type ZipSource = Buffer | string

/** The total cap over the bytes an extractor WRITES (regular members plus, per link, the file it copies): a link
 *  declares only its text but is written as a copy of its target. Run before any unpack. */
export function assertWithinTotalCap(written: ZipEntry[]): void {
  let total = 0
  for (const e of written) total += e.size
  if (total > MAX_TOTAL_UNCOMPRESSED) throw new ZipError('zip_too_large', 'Archive expands past the total uncompressed-size cap.')
}

export type ZipErrorCode =
  | 'bad_zip' // not a zip archive, or a structurally corrupt one
  | 'encrypted_zip'
  | 'unsupported_compression'
  | 'zip_too_large' // declared or actual sizes over the caps above
  | 'zip_crc_mismatch' // a member failed its CRC-32 check

export class ZipError extends Error {
  override name = 'ZipError'
  constructor(public code: ZipErrorCode, msg: string) { super(msg) }
}

/** An archive member as the file selector sees it (a zip entry or a file of an extracted tar.gz). */
export interface ArchiveMember {
  name: string // archive path, forward slashes
  isDir: boolean
  symlink: boolean
}

/** One central-directory member. `dataOffset` is resolved through the LOCAL header. `symlink` marks a Unix S_IFLNK
 *  member (`zip -y`), whose bytes are the link TARGET path. */
export interface ZipEntry extends ArchiveMember {
  crc32: number
  method: number // 0 = stored, 8 = deflate
  compSize: number
  size: number // uncompressed
  dataOffset: number
}

const [EOCD_SIG, EOCD64_LOCATOR_SIG, EOCD64_SIG] = [0x06054b50, 0x07064b50, 0x06064b50]
const [CD_ENTRY_SIG, LOCAL_HEADER_SIG] = [0x02014b50, 0x04034b50]
const ZIP64_EXTRA_ID = 0x0001
const UTF8_NAME_FLAG = 0x0800
const ENCRYPTED_FLAG = 0x0001
const CD_CORRUPT = 'Central directory is truncated or corrupt.'

/** Positioned reads of an archive, from memory or from its file: up to `length` bytes, fewer at its end. */
type Bytes = { readonly size: number; read(offset: number, length: number): Buffer; close(): void }

function bytesOf(source: ZipSource): Bytes {
  if (typeof source !== 'string') return { size: source.length, read: (at, length) => source.subarray(at, at + length), close: () => {} }
  const fd = openSync(source, 'r')
  const size = fstatSync(fd).size
  const read = (at: number, length: number): Buffer => {
    const out = Buffer.alloc(Math.max(0, Math.min(length, size - at)))
    return out.subarray(0, readSync(fd, out, 0, out.length, at))
  }
  return { size, read, close: () => closeSync(fd) }
}

/** Exactly `length` bytes at `offset`, or `bad_zip` with `problem` when the archive ends first. */
function need(bytes: Bytes, offset: number, length: number, problem: string): Buffer {
  const got = offset < 0 ? Buffer.alloc(0) : bytes.read(offset, length)
  if (got.length < length) throw new ZipError('bad_zip', problem)
  return got
}

/** Every member of a zip's central directory (Zip64 honoured); a ZipError on anything malformed or over a cap. */
export function readZipEntries(source: ZipSource): ZipEntry[] {
  const bytes = bytesOf(source)
  try {
    const { count, offset } = directoryLocation(bytes)
    if (count > MAX_ENTRIES) throw new ZipError('bad_zip', `Archive lists ${count} members (cap ${MAX_ENTRIES}).`)
    const entries: ZipEntry[] = []
    let at = offset
    let total = 0
    for (let i = 0; i < count; i++) {
      const { entry, next } = directoryEntry(bytes, at)
      total += entry.size
      if (total > MAX_TOTAL_UNCOMPRESSED) throw new ZipError('zip_too_large', 'Archive expands past the total uncompressed-size cap.')
      entries.push(entry)
      at = next
    }
    return entries
  } finally {
    bytes.close()
  }
}

/** The central directory's start and entry count, from the end record in the last 64 KiB plus its fixed size. */
function directoryLocation(bytes: Bytes): { count: number; offset: number } {
  const tailAt = Math.max(0, bytes.size - TAIL_BYTES)
  const tail = Buffer.from(bytes.read(tailAt, bytes.size - tailAt))
  let eocd = -1
  for (let i = tail.length - 22; i >= 0 && eocd < 0; i--) if (tail.readUInt32LE(i) === EOCD_SIG) eocd = i
  if (eocd < 0) throw new ZipError('bad_zip', 'This file is not a zip archive.')
  const count = tail.readUInt16LE(eocd + 10)
  const offset = tail.readUInt32LE(eocd + 16)
  // Zip64: the EOCD's fields saturate; the real values live in the EOCD64 record the locator before it points at.
  if (offset !== 0xffffffff && count !== 0xffff) return { count, offset }
  const locator = tailAt + eocd - 20
  if (locator < 0 || need(bytes, locator, 20, CD_CORRUPT).readUInt32LE(0) !== EOCD64_LOCATOR_SIG)
    throw new ZipError('bad_zip', 'Zip64 archive is missing its EOCD64 locator.')
  const eocd64At = u64(need(bytes, locator + 8, 8, CD_CORRUPT), 0)
  const eocd64 = need(bytes, eocd64At, 56, 'Zip64 archive has a corrupt EOCD64 record.')
  if (eocd64.readUInt32LE(0) !== EOCD64_SIG) throw new ZipError('bad_zip', 'Zip64 archive has a corrupt EOCD64 record.')
  return { count: u64(eocd64, 32), offset: u64(eocd64, 48) }
}

/** One central-directory entry at `at`, checked, and where the next one starts. */
function directoryEntry(bytes: Bytes, at: number): { entry: ZipEntry; next: number } {
  const head = need(bytes, at, 46, CD_CORRUPT)
  if (head.readUInt32LE(0) !== CD_ENTRY_SIG) throw new ZipError('bad_zip', CD_CORRUPT)
  const flags = head.readUInt16LE(8)
  const nameLen = head.readUInt16LE(28)
  const extraLen = head.readUInt16LE(30)
  const variable = need(bytes, at + 46, nameLen + extraLen + head.readUInt16LE(32), CD_CORRUPT)
  const name = variable.toString(flags & UTF8_NAME_FLAG ? 'utf8' : 'latin1', 0, nameLen)
  const sizes = zip64Sizes(variable.subarray(nameLen, nameLen + extraLen), {
    size: head.readUInt32LE(24),
    compSize: head.readUInt32LE(20),
    localOffset: head.readUInt32LE(42),
  })
  const method = head.readUInt16LE(10)
  assertReadable(name, flags, method, sizes.size)
  // A made-by high byte of 3 is the Unix creator stamp; the mode is in the external attributes' high 16 bits.
  const symlink = head.readUInt16LE(4) >> 8 === 3 && ((head.readUInt32LE(38) >>> 16) & 0o170000) === 0o120000
  const dataOffset = dataOffsetOf(bytes, name, sizes.localOffset, sizes.compSize)
  const entry = { name, isDir: name.endsWith('/'), symlink, crc32: head.readUInt32LE(16), method, compSize: sizes.compSize, size: sizes.size, dataOffset }
  return { entry, next: at + 46 + variable.length }
}

type MemberSizes = { size: number; compSize: number; localOffset: number }

/** The Zip64 extra field's 64-bit values, in order, each only for a field whose 32-bit original is 0xFFFFFFFF. */
function zip64Sizes(extra: Buffer, sizes: MemberSizes): MemberSizes {
  const out = { ...sizes }
  for (let q = 0; q + 4 <= extra.length; ) {
    const fieldEnd = q + 4 + extra.readUInt16LE(q + 2)
    if (fieldEnd > extra.length) break
    if (extra.readUInt16LE(q) === ZIP64_EXTRA_ID) {
      let r = q + 4
      for (const field of ['size', 'compSize', 'localOffset'] as const) {
        if (out[field] !== 0xffffffff || r + 8 > fieldEnd) continue
        out[field] = u64(extra, r)
        r += 8
      }
    }
    q = fieldEnd
  }
  return out
}

function assertReadable(name: string, flags: number, method: number, size: number): void {
  if (flags & ENCRYPTED_FLAG)
    throw new ZipError('encrypted_zip', `"${name}" is encrypted — password-protected archives aren't supported. Re-zip it without a password.`)
  if (method !== 0 && method !== 8)
    throw new ZipError('unsupported_compression', `"${name}" uses compression method ${method} (only stored and deflate are supported).`)
  if (size > MAX_ENTRY_UNCOMPRESSED) throw new ZipError('zip_too_large', `"${name}" expands past the ${MAX_ENTRY_UNCOMPRESSED / 2 ** 30} GiB per-member cap.`)
}

/** Where a member's bytes start, through its local header's own name/extra lengths. */
function dataOffsetOf(bytes: Bytes, name: string, localOffset: number, compSize: number): number {
  const corrupt = `"${name}" has a corrupt local header.`
  const local = need(bytes, localOffset, 30, corrupt)
  if (local.readUInt32LE(0) !== LOCAL_HEADER_SIG) throw new ZipError('bad_zip', corrupt)
  const dataOffset = localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
  if (dataOffset + compSize > bytes.size) throw new ZipError('bad_zip', `"${name}" data runs past the end of the archive.`)
  return dataOffset
}

function u64(buf: Buffer, off: number): number {
  const v = buf.readBigUInt64LE(off)
  if (v > Number.MAX_SAFE_INTEGER) throw new ZipError('bad_zip', 'Zip64 field exceeds a safe integer.')
  return Number(v)
}

// CRC-32 (IEEE 802.3): Node's native zlib.crc32 (>= 20.15 / 22.2), read off the namespace since the Android bundle's
// Node 18 has none, with the table loop as its fallback.
const nativeCrc32 = (nodeZlib as { crc32?: (data: Uint8Array, value?: number) => number }).crc32
const crcTables: { table?: Uint32Array } = {}

/** The CRC-32 of `data`, continuing from `previous` (the CRC of the bytes before it), so a stream is checked chunk by chunk. */
export function crc32(data: Uint8Array, previous = 0): number {
  if (nativeCrc32) return nativeCrc32(data, previous) >>> 0
  const table = (crcTables.table ??= crcTable())
  let c = (previous ^ 0xffffffff) >>> 0
  for (let i = 0; i < data.length; i++) c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function crcTable(): Uint32Array {
  return Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
    return n >>> 0
  })
}

/** One member of an archive in memory, inflated with its declared size as the cap and checked (extractZipFiles). */
export function inflateEntry(buf: Buffer, entry: ZipEntry): Buffer {
  const raw = buf.subarray(entry.dataOffset, entry.dataOffset + entry.compSize)
  let data: Buffer
  try {
    data = entry.method === 8 ? nodeZlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) }) : raw
  } catch (e) {
    throw inflateFailure(entry, e)
  }
  return verifiedMember(entry, data)
}

/** A link member's text (DLSF-C-043), read only when its declared size is at most MAX_LINK_BYTES and inflated with
 *  that cap; null when the link is over it (dropped as dangling). Any other fault refuses as for a member. */
export function readLinkText(source: ZipSource, entry: ZipEntry): string | null {
  if (entry.size > MAX_LINK_BYTES || entry.compSize > MAX_LINK_COMPRESSED) return null
  const bytes = bytesOf(source)
  let raw: Buffer
  try {
    raw = Buffer.from(bytes.read(entry.dataOffset, entry.compSize))
  } finally {
    bytes.close()
  }
  let data: Buffer
  try {
    data = entry.method === 8 ? nodeZlib.inflateRawSync(raw, { maxOutputLength: MAX_LINK_BYTES }) : raw
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') return null
    throw inflateFailure(entry, e)
  }
  if (entry.method === 8 && data.length > entry.size) throw overrun(entry)
  return verifiedMember(entry, data).toString('utf8')
}

/** Unpacks one member into `target` as a stream: the produced count is capped at the declared size and compared with
 *  it, and the CRC-32 is computed as it streams (DLSF-C-107). A partial `target` is left for the caller's cleanup. */
export async function unpackMember(source: ZipSource, entry: ZipEntry, target: string): Promise<void> {
  const check = new MemberCheck(entry)
  try {
    if (entry.method === 8) await pipeline(compressedBytes(source, entry), nodeZlib.createInflateRaw(), check, createWriteStream(target))
    else await pipeline(compressedBytes(source, entry), check, createWriteStream(target))
  } catch (e) {
    if (e instanceof ZipError) throw e
    // zlib's own failures carry a Z_ code; a write failure (a full disk) is not the archive's fault.
    if (/^Z_/.test(String((e as NodeJS.ErrnoException).code))) throw inflateFailure(entry, e)
    throw e
  }
}

function compressedBytes(source: ZipSource, entry: ZipEntry): Readable {
  if (entry.compSize === 0) return Readable.from([])
  if (typeof source !== 'string') return Readable.from([source.subarray(entry.dataOffset, entry.dataOffset + entry.compSize)], { objectMode: false })
  return createReadStream(source, { start: entry.dataOffset, end: entry.dataOffset + entry.compSize - 1 })
}

/** Counts and checksums a member's bytes as they pass, refusing the first byte past the declared size. */
class MemberCheck extends Transform {
  private produced = 0
  private crc = 0

  constructor(private readonly entry: ZipEntry) {
    super()
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.produced += chunk.length
    if (this.produced > this.entry.size) done(overrun(this.entry))
    else {
      this.crc = crc32(chunk, this.crc)
      done(null, chunk)
    }
  }

  override _flush(done: TransformCallback): void {
    if (this.produced !== this.entry.size) done(sizeMismatch(this.entry))
    else done(this.crc === this.entry.crc32 >>> 0 ? null : crcMismatch(this.entry))
  }
}

/** Past the declared size: a deflated member expands too far (413); a stored one simply does not match (400). */
const overrun = (entry: ZipEntry): ZipError =>
  entry.method === 8 ? new ZipError('zip_too_large', `"${entry.name}" expands past its declared size.`) : sizeMismatch(entry)
const sizeMismatch = (entry: ZipEntry): ZipError => new ZipError('bad_zip', `"${entry.name}" does not match its declared size.`)
const crcMismatch = (entry: ZipEntry): ZipError => new ZipError('zip_crc_mismatch', `"${entry.name}" failed its CRC-32 check — the archive is corrupt.`)

function inflateFailure(entry: ZipEntry, e: unknown): ZipError {
  if ((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') return overrun(entry)
  return new ZipError('bad_zip', `"${entry.name}" could not be decompressed — the archive is corrupt.`)
}

function verifiedMember(entry: ZipEntry, data: Buffer): Buffer {
  if (data.length !== entry.size) throw sizeMismatch(entry)
  if (crc32(data) !== entry.crc32 >>> 0) throw crcMismatch(entry)
  return data
}

/** Install markers: written into every dir the upload flow creates (ZIP_BUILD) and last into a staged release install
 *  (RELEASE_INSTALL); here so the extractors refuse to carry one in. */
export const ZIP_BUILD_MARKER = '.turbollm-zip-install'

export const RELEASE_INSTALL_MARKER = '.turbollm-release-install'

/** True for a member named as one of this app's install markers, which an archive must never supply. */
export function isInstallMarkerName(memberName: string): boolean {
  // Compared the way NTFS resolves a name, on every platform: everything from the first ':' names a stream of the file
  // before it; Win32 drops trailing dots and spaces; case is ignored there and on default APFS. Upcased, so look-alikes
  // that upcase to ASCII ('ı', 'ſ') match too.
  const file = posix.basename(memberName.replaceAll('\\', '/')).split(':')[0]!.toUpperCase()
  return [ZIP_BUILD_MARKER, RELEASE_INSTALL_MARKER].some((marker) => {
    const name = marker.toUpperCase()
    return file.startsWith(name) && /^[. ]*$/.test(file.slice(name.length))
  })
}

/** Extract EVERY file member into destDir (the Linux/Android .zip extractor). A link member is written as a copy of the
 *  member inside destDir it names, else dropped (also when over the link cap); a member whose path leaves destDir is
 *  refused `bad_zip` before anything is written; install markers are never extracted. */
export async function extractZipAll(source: ZipSource, destDir: string): Promise<void> {
  const root = resolve(destDir)
  await mkdir(root, { recursive: true })
  const entries = readZipEntries(source).filter((e) => !isInstallMarkerName(e.name))
  const byPath = new Map(entries.map((e) => [containedPath(root, e.name, e.isDir), e]))
  // Links are resolved first: their copies count toward the cap, checked before any unpack.
  const copies: Array<[string, ZipEntry]> = []
  for (const [target, entry] of byPath) {
    const real = entry.symlink ? resolveLinkedFile(source, root, byPath, target, entry, 0) : null
    if (real) copies.push([target, real])
  }
  assertWithinTotalCap([...[...byPath.values()].filter((e) => !e.isDir && !e.symlink), ...copies.map(([, real]) => real)])
  for (const [target, entry] of byPath) {
    if (entry.isDir) await mkdir(target, { recursive: true })
    else if (!entry.symlink) await writeMember(source, entry, target)
  }
  for (const [target, real] of copies) await writeMember(source, real, target)
}

async function writeMember(source: ZipSource, entry: ZipEntry, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  await unpackMember(source, entry, target)
}

/** The regular member a link ultimately names; null when it dangles, loops, is over the cap or leaves root. */
function resolveLinkedFile(source: ZipSource, root: string, byPath: Map<string, ZipEntry>, linkPath: string, link: ZipEntry, depth: number): ZipEntry | null {
  if (depth > 8) return null // a link chain this long loops
  const linkText = readLinkText(source, link)
  if (linkText === null) return null
  const targetPath = resolve(dirname(linkPath), linkText.replaceAll('\\', '/'))
  const insideRoot = !posix.isAbsolute(linkText) && !/^[A-Za-z]:/.test(linkText) && targetPath.startsWith(root + sep)
  const target = insideRoot ? byPath.get(targetPath) : undefined
  if (!target || target.isDir) return null
  return target.symlink ? resolveLinkedFile(source, root, byPath, targetPath, target, depth + 1) : target
}

/** A directory member may resolve to root itself (`bsdtar` writes './'); a file member must land strictly inside. */
function containedPath(root: string, memberName: string, isDir: boolean): string {
  const name = posix.normalize(memberName.replaceAll('\\', '/'))
  const escapes = name === '..' || name.startsWith('../') || posix.isAbsolute(name) || /^[A-Za-z]:/.test(name)
  const target = resolve(root, name)
  if (escapes || !(target.startsWith(root + sep) || (isDir && target === root)))
    throw new ZipError('bad_zip', `"${memberName}" would extract outside the destination.`)
  return target
}
