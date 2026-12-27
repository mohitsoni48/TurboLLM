// Which files a chat folder may keep (GitHub #341): text and code as UTF-8, a few image formats checked by their
// magic bytes, and PDF. Never Office (ADR-150) and never SVG, which would be script on the daemon origin (ADR-458).
// The client's Content-Type is never consulted: the name's extension and the bytes decide.
import type { FolderFileKind, FolderFileLimits, FolderFileRefusal } from '../../contract/folder-files'
import { downloadFileName } from '../attachments'

const MB = 1024 * 1024
const TEXT_MIME = 'text/plain; charset=utf-8'

const TEXT_EXTS = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'log', 'xml',
  'html', 'css', 'js', 'jsx', 'mjs', 'ts', 'tsx', 'py', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'rb',
  'php', 'sh', 'ps1', 'sql', 'swift', 'lua', 'r']

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
}

const IMAGE_SIGNATURE_BY_EXT: Record<string, (bytes: Uint8Array) => boolean> = {
  png: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpg: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  jpeg: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  gif: (b) => startsWithText(b, 'GIF87a') || startsWithText(b, 'GIF89a'),
  webp: (b) => startsWithText(b, 'RIFF') && startsWithText(b.subarray(8), 'WEBP'),
  bmp: (b) => startsWithText(b, 'BM'),
  avif: (b) => startsWithText(b.subarray(4), 'ftypavif') || startsWithText(b.subarray(4), 'ftypavis'),
}

const ACCEPTED_EXTS = [...TEXT_EXTS, ...Object.keys(IMAGE_MIME_BY_EXT), 'pdf']

/** Every extension a folder file may have; the blob store builds paths only from these. */
export const FOLDER_FILE_EXTS: ReadonlySet<string> = new Set(ACCEPTED_EXTS)

export const FOLDER_FILE_LIMITS: FolderFileLimits = {
  maxFiles: 50,
  maxFolderBytes: 200 * MB,
  maxBytesByKind: { text: 10 * MB, image: 20 * MB, pdf: 10 * MB },
  acceptedExts: ACCEPTED_EXTS,
}

export type FolderFileClassification =
  | { ok: true; kind: FolderFileKind; ext: string; mime: string }
  | { ok: false; reason: FolderFileRefusal }

/** Whether a folder may keep a file with this name and these bytes, and as what. */
export function classifyFolderFile(name: string, bytes: Uint8Array): FolderFileClassification {
  const ext = extensionOf(name)
  const kind = ext === null ? null : kindOfExtension(ext)
  if (ext === null || kind === null) return { ok: false, reason: 'type_not_allowed' }
  if (bytes.byteLength > FOLDER_FILE_LIMITS.maxBytesByKind[kind]) return { ok: false, reason: 'file_too_large' }
  const contentRefusal = refuseContent(kind, ext, bytes)
  if (contentRefusal !== null) return { ok: false, reason: contentRefusal }
  return { ok: true, kind, ext, mime: folderFileServeMime(kind, ext) }
}

/** The Content-Type a folder file is served with: every text kind as plain text, so HTML never renders. */
export function folderFileServeMime(kind: FolderFileKind, ext: string): string {
  if (kind === 'text') return TEXT_MIME
  if (kind === 'pdf') return 'application/pdf'
  return IMAGE_MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

/** A display name with no folder, control, quote or bidi characters, ending in `.<ext>`. */
export function sanitizeDisplayName(raw: string, ext: string): string {
  return downloadFileName(raw, `x.${ext}`)
}

/** Bytes as B, KB or MB with at most one decimal, as every daemon-written folder-file message gives a size. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < MB) return `${oneDecimal(bytes / 1024)} KB`
  return `${oneDecimal(bytes / MB)} MB`
}

function oneDecimal(value: number): string {
  return String(Math.round(value * 10) / 10)
}

/** `wanted`, or `wanted` with " (2)", " (3)"... before its extension, so it differs from every taken name ignoring case. */
export function uniqueName(wanted: string, taken: ReadonlySet<string>): string {
  const takenLower = new Set(Array.from(taken, (name) => name.toLowerCase()))
  if (!takenLower.has(wanted.toLowerCase())) return wanted
  const dot = wanted.lastIndexOf('.')
  const [stem, extension] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, '']
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${extension}`
    if (!takenLower.has(candidate.toLowerCase())) return candidate
  }
}

function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? null : name.slice(dot + 1).toLowerCase()
}

function kindOfExtension(ext: string): FolderFileKind | null {
  if (TEXT_EXTS.includes(ext)) return 'text'
  if (Object.hasOwn(IMAGE_MIME_BY_EXT, ext)) return 'image'
  return ext === 'pdf' ? 'pdf' : null
}

function refuseContent(kind: FolderFileKind, ext: string, bytes: Uint8Array): FolderFileRefusal | null {
  if (kind === 'text') return isCleanUtf8(bytes) ? null : 'not_utf8_text'
  if (kind === 'pdf') return startsWithText(bytes, '%PDF-') ? null : 'content_mismatch'
  return IMAGE_SIGNATURE_BY_EXT[ext]?.(bytes) ? null : 'content_mismatch'
}

function isCleanUtf8(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false
  // Invalid UTF-8 decodes to U+FFFD, which doesn't encode back to the same bytes. (Not TextDecoder's `fatal`, which a
  // Node built without ICU, as on Android, refuses.)
  const original = Buffer.from(bytes)
  return Buffer.from(original.toString('utf8'), 'utf8').equals(original)
}

function startsWithText(bytes: Uint8Array, text: string): boolean {
  return startsWith(bytes, Array.from(text, (ch) => ch.charCodeAt(0)))
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return bytes.byteLength >= prefix.length && prefix.every((byte, i) => bytes[i] === byte)
}
