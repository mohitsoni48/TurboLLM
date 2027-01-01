// The byte layout of a stored (uncompressed) zip archive the export writes (MGGL-C-105): every entry's local header,
// data and data descriptor in order, then the central directory and the end records, with Zip64 records wherever a
// size or offset passes the 32-bit fields. The layout alone fixes every length, so the export plan states the exact
// archive size before a byte is read (MGGL-C-030.2) and the writer sends exactly that many.

export interface PlannedEntry {
  name: string
  bytes: number
}

export interface EntryLayout {
  name: string
  nameBytes: Buffer
  bytes: number
  offset: number
  /** Whether this entry's sizes or offset need the Zip64 extra field. */
  sizes64: boolean
  offset64: boolean
  localLength: number
  descriptorLength: number
  centralLength: number
}

export interface ArchiveLayout {
  entries: EntryLayout[]
  centralOffset: number
  centralLength: number
  /** Whether the end needs the Zip64 end record and locator. */
  end64: boolean
  total: number
}

export const MAX32 = 0xffffffff
export const MAX16 = 0xffff
export const LOCAL_HEADER = 30
export const CENTRAL_HEADER = 46
export const END_RECORD = 22
export const ZIP64_END_RECORD = 56
export const ZIP64_LOCATOR = 20

/** One entry's place and record lengths: Zip64 sizes past 4 GiB - 1, a Zip64 offset past it (APPNOTE 4.5.3). */
function entryLayout(entry: PlannedEntry, offset: number): EntryLayout {
  const nameBytes = Buffer.from(entry.name, 'utf8')
  const sizes64 = entry.bytes >= MAX32
  const offset64 = offset >= MAX32
  const localLength = LOCAL_HEADER + nameBytes.length + (sizes64 ? 20 : 0)
  const descriptorLength = sizes64 ? 24 : 16
  const centralExtra = sizes64 || offset64 ? 4 + (sizes64 ? 16 : 0) + (offset64 ? 8 : 0) : 0
  return { name: entry.name, nameBytes, bytes: entry.bytes, offset, sizes64, offset64, localLength, descriptorLength, centralLength: CENTRAL_HEADER + nameBytes.length + centralExtra }
}

export function layoutArchive(planned: readonly PlannedEntry[]): ArchiveLayout {
  const entries: EntryLayout[] = []
  let offset = 0
  for (const entry of planned) {
    const laid = entryLayout(entry, offset)
    entries.push(laid)
    offset += laid.localLength + entry.bytes + laid.descriptorLength
  }
  const centralOffset = offset
  const centralLength = entries.reduce((sum, entry) => sum + entry.centralLength, 0)
  const end64 = entries.length >= MAX16 || centralOffset >= MAX32 || centralLength >= MAX32 || entries.some((e) => e.sizes64 || e.offset64)
  const total = centralOffset + centralLength + (end64 ? ZIP64_END_RECORD + ZIP64_LOCATOR : 0) + END_RECORD
  return { entries, centralOffset, centralLength, end64, total }
}
