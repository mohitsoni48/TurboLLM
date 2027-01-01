// Bounds and checks on an untrusted with-media export (MGGL-C-042, MGGL-C-109): whole-file refusals (size, entry
// count, unpacked total, no chat file, not an archive) and per-entry skips (outside the export, over the media size
// cap, not media by content, hash or size mismatch, missing), with entries no message refers to ignored.
import { sniffContentType, UNKNOWN_TYPE } from '../../domain/content-type'
import { MGEN_LIMITS } from '../../domain/values'
import { CHAT_ENTRY, GALLERY_VALUES } from './gallery-values'

export interface CheckedEntry {
  name: string
  declared_bytes: number
  actual_bytes: number
  head_hex: string
  referenced: boolean
  hash_matches: boolean
}

export interface ImportCheckInput {
  file_bytes: number
  signature: 'archive' | 'json' | 'other' | string
  has_chat_file: boolean
  entries: CheckedEntry[]
  missing_references: number
}

export type ImportRefusalKind = 'too_large' | 'too_many_entries' | 'unpacked_too_large' | 'invalid'
export type SkipReason = 'outside' | 'too_large' | 'not_media' | 'hash_mismatch' | 'missing'

export type ImportCheckAnswer =
  | { outcome: 'refused'; refusal: ImportRefusalKind; message: 'mggl.import.too_large' | 'mggl.import.invalid' }
  | { outcome: 'imported'; imported: string[]; skipped: { name: string | null; reason: SkipReason }[]; skipped_count: number; ignored: string[] }

/** A whole-file refusal from what is known before any entry is read: size, signature, entry count, declared total. */
export function archiveRefusal(input: { file_bytes: number; signature: string; has_chat_file: boolean; entry_count: number; declared_total: number }): ImportRefusalKind | null {
  if (input.file_bytes > GALLERY_VALUES.importMaxBytes) return 'too_large'
  if (input.signature !== 'archive' || !input.has_chat_file) return 'invalid'
  if (input.entry_count > GALLERY_VALUES.importMaxEntries) return 'too_many_entries'
  if (input.declared_total > GALLERY_VALUES.importMaxBytes) return 'unpacked_too_large'
  return null
}

/** Whether an entry name stays inside the export: relative, no parent step, no drive or root. */
export function isInsideName(name: string): boolean {
  if (name.startsWith('/') || name.startsWith('\\') || /^[a-zA-Z]:/.test(name)) return false
  return !name.split(/[/\\]/).some((part) => part === '..')
}

/** Why one referenced entry is left out, or null when it imports. */
export function entrySkip(entry: { name: string; actual_bytes: number; head: Uint8Array; hash_matches: boolean }): SkipReason | null {
  if (!isInsideName(entry.name)) return 'outside'
  if (entry.actual_bytes > MGEN_LIMITS.mediaMaxBytes) return 'too_large'
  if (sniffContentType(entry.head) === UNKNOWN_TYPE) return 'not_media'
  if (!entry.hash_matches) return 'hash_mismatch'
  return null
}

/** What becomes of one entry: the chat file and unreferenced entries are ignored, the rest imported or skipped. */
function entryFate(entry: ImportCheckInput['entries'][number]): 'ignored' | 'imported' | SkipReason {
  if (entry.name === CHAT_ENTRY) return 'ignored'
  if (!isInsideName(entry.name)) return 'outside'
  if (!entry.referenced) return 'ignored'
  return entrySkip({ ...entry, head: Buffer.from(entry.head_hex, 'hex') }) ?? 'imported'
}

export function importCheck(input: ImportCheckInput): ImportCheckAnswer {
  const declaredTotal = input.entries.reduce((sum, entry) => sum + entry.declared_bytes, 0)
  const early = archiveRefusal({ ...input, entry_count: input.entries.length, declared_total: declaredTotal })
  if (early) return refused(early)
  const imported: string[] = []
  const skipped: { name: string | null; reason: SkipReason }[] = []
  const ignored: string[] = []
  let unpacked = 0
  for (const entry of input.entries) {
    unpacked += entry.actual_bytes
    if (unpacked > GALLERY_VALUES.importMaxBytes) return refused('unpacked_too_large')
    const fate = entryFate(entry)
    if (fate === 'ignored') ignored.push(entry.name)
    else if (fate === 'imported') imported.push(entry.name)
    else skipped.push({ name: entry.name, reason: fate })
  }
  for (let i = 0; i < input.missing_references; i++) skipped.push({ name: null, reason: 'missing' })
  return { outcome: 'imported', imported, skipped, skipped_count: skipped.length, ignored }
}

function refused(refusal: ImportRefusalKind): ImportCheckAnswer {
  return { outcome: 'refused', refusal, message: refusal === 'invalid' ? 'mggl.import.invalid' : 'mggl.import.too_large' }
}
