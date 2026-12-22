import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FolderFileKind } from '../../contract/folder-files'
import {
  FOLDER_FILE_EXTS,
  FOLDER_FILE_LIMITS,
  classifyFolderFile,
  folderFileServeMime,
  formatFileSize,
  sanitizeDisplayName,
  uniqueName,
} from './file-type-policy'

const MB = 1024 * 1024
const TEXT_EXTS = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'log', 'xml',
  'html', 'css', 'js', 'jsx', 'mjs', 'ts', 'tsx', 'py', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'rb',
  'php', 'sh', 'ps1', 'sql', 'swift', 'lua', 'r']

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG = [0xff, 0xd8, 0xff, 0xe0]
const IMAGE_HEADERS: Record<string, { bytes: number[]; mime: string }> = {
  png: { bytes: PNG, mime: 'image/png' },
  jpg: { bytes: JPEG, mime: 'image/jpeg' },
  jpeg: { bytes: JPEG, mime: 'image/jpeg' },
  gif: { bytes: ascii('GIF89a'), mime: 'image/gif' },
  webp: { bytes: [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')], mime: 'image/webp' },
  bmp: { bytes: ascii('BM'), mime: 'image/bmp' },
  avif: { bytes: [0, 0, 0, 0x1c, ...ascii('ftypavif')], mime: 'image/avif' },
}

function ascii(text: string): number[] {
  return Array.from(text, (ch) => ch.charCodeAt(0))
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function sized(header: number[], size: number, fill = 0): Uint8Array {
  const bytes = new Uint8Array(size).fill(fill)
  bytes.set(header)
  return bytes
}

function refusal(name: string, bytes: Uint8Array): string | undefined {
  const result = classifyFolderFile(name, bytes)
  return result.ok ? undefined : result.reason
}

test('limits are 50 files, 200 MB per folder, per-kind caps and the accepted extensions', () => {
  assert.deepEqual(FOLDER_FILE_LIMITS, {
    maxFiles: 50,
    maxFolderBytes: 200 * MB,
    maxBytesByKind: { text: 10 * MB, image: 20 * MB, pdf: 10 * MB },
    acceptedExts: [...TEXT_EXTS, ...Object.keys(IMAGE_HEADERS), 'pdf'],
  })
})

test('a file size reads as B, KB or MB with at most one decimal', () => {
  assert.equal(formatFileSize(512), '512 B')
  assert.equal(formatFileSize(1536), '1.5 KB')
  assert.equal(formatFileSize(12 * 1024), '12 KB')
  assert.equal(formatFileSize(1.2 * MB), '1.2 MB')
  assert.equal(formatFileSize(200 * MB), '200 MB')
})

test('the accepted extensions are exactly the extensions a folder file may have', () => {
  assert.deepEqual(new Set(FOLDER_FILE_LIMITS.acceptedExts), FOLDER_FILE_EXTS)
})

test('every allowed text extension accepts valid UTF-8', () => {
  for (const ext of TEXT_EXTS) {
    const result = classifyFolderFile(`file.${ext}`, utf8('héllo — world\n'))
    assert.deepEqual(result, { ok: true, kind: 'text', ext, mime: 'text/plain; charset=utf-8' }, ext)
    assert.ok(FOLDER_FILE_EXTS.has(ext), ext)
  }
})

test('invalid UTF-8 text is refused as not_utf8_text', () => {
  assert.equal(refusal('a.txt', new Uint8Array([0x61, 0xc3, 0x28])), 'not_utf8_text')
})

test('a NUL byte in text is refused as not_utf8_text', () => {
  assert.equal(refusal('a.md', new Uint8Array([0x61, 0x00, 0x62])), 'not_utf8_text')
})

test('image headers are accepted with their mime', () => {
  for (const [ext, header] of Object.entries(IMAGE_HEADERS)) {
    const result = classifyFolderFile(`pic.${ext}`, sized(header.bytes, 64))
    assert.deepEqual(result, { ok: true, kind: 'image', ext, mime: header.mime }, ext)
  }
})

test('a png name with JPEG bytes is a content_mismatch', () => {
  assert.equal(refusal('photo.png', sized(JPEG, 64)), 'content_mismatch')
})

test('a pdf is accepted only with a leading %PDF-', () => {
  assert.deepEqual(classifyFolderFile('x.pdf', utf8('%PDF-1.7\n...')),
    { ok: true, kind: 'pdf', ext: 'pdf', mime: 'application/pdf' })
  assert.equal(refusal('x.pdf', utf8('not a pdf')), 'content_mismatch')
})

test('svg, Office files and names without an extension are type_not_allowed', () => {
  for (const name of ['logo.svg', 'a.docx', 'b.xlsx', 'c.pptx', 'd.doc', 'e.xls', 'f.ppt', 'g.odt', 'noext', 'x.exe']) {
    assert.equal(refusal(name, utf8('<svg/>')), 'type_not_allowed', name)
  }
})

test('the extension is compared lower-case', () => {
  const result = classifyFolderFile('Report.MD', utf8('# hi'))
  assert.equal(result.ok && result.ext, 'md')
})

test('one byte over a kind cap is file_too_large, exactly at the cap is ok', () => {
  const cases: Array<{ kind: FolderFileKind; name: string; header: number[]; fill: number }> = [
    { kind: 'text', name: 'big.txt', header: [], fill: 0x61 },
    { kind: 'image', name: 'big.png', header: PNG, fill: 0 },
    { kind: 'pdf', name: 'big.pdf', header: ascii('%PDF-'), fill: 0x20 },
  ]
  for (const { kind, name, header, fill } of cases) {
    const cap = FOLDER_FILE_LIMITS.maxBytesByKind[kind]
    assert.equal(refusal(name, sized(header, cap + 1, fill)), 'file_too_large', kind)
    assert.equal(classifyFolderFile(name, sized(header, cap, fill)).ok, true, kind)
  }
})

test('text kinds are served as plain text, whatever the extension', () => {
  assert.equal(folderFileServeMime('text', 'html'), 'text/plain; charset=utf-8')
  assert.equal(folderFileServeMime('image', 'jpg'), 'image/jpeg')
  assert.equal(folderFileServeMime('pdf', 'pdf'), 'application/pdf')
})

test('a display name has no folder, control or bidi characters and keeps its extension', () => {
  const name = sanitizeDisplayName('../a‮.md', 'md')
  assert.ok(!/[/\\\p{Cc}\p{Cf}]/u.test(name), name)
  assert.ok(name.endsWith('.md'), name)
})

test('uniqueName suffixes taken names case-insensitively', () => {
  assert.equal(uniqueName('report.md', new Set(['REPORT.md'])), 'report (2).md')
  assert.equal(uniqueName('report.md', new Set(['REPORT.md', 'report (2).md'])), 'report (3).md')
  assert.equal(uniqueName('report.md', new Set()), 'report.md')
})

// The Android app's embedded Node has no ICU, where TextDecoder's `fatal` option throws.
test('classifyFolderFile: a text file is accepted on a runtime whose TextDecoder refuses fatal', (t) => {
  const Real = globalThis.TextDecoder
  t.after(() => { globalThis.TextDecoder = Real })
  globalThis.TextDecoder = class extends Real {
    constructor(label?: string, options?: { fatal?: boolean }) {
      if (options?.fatal) throw new TypeError('fatal is not supported without ICU')
      super(label, options)
    }
  }
  assert.equal(classifyFolderFile('notes.md', utf8('café notes')).ok, true)
  assert.equal(classifyFolderFile('notes.md', new Uint8Array([0x63, 0xe9, 0x20])).ok, false)
})
