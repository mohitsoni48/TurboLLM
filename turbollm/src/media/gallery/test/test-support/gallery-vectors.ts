// The approved vector files, fixtures, strings and values of media-generation/gallery
// (specs/media-generation/gallery/validation/ and common.md), and the test names that map a vector case back to the
// criterion IDs it proves.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { VectorCase, VectorFile } from '../../../test/test-support/vectors'

const SPEC = fileURLToPath(new URL('../../../../../../specs/media-generation/gallery/', import.meta.url))
const VALIDATION = join(SPEC, 'validation')

export function loadGalleryVectors<I = Record<string, unknown>, E = Record<string, unknown>>(name: string): VectorFile<I, E> {
  return JSON.parse(readFileSync(join(VALIDATION, 'vectors', `${name}.json`), 'utf8')) as VectorFile<I, E>
}

export function galleryFixturePath(name: string): string {
  return join(VALIDATION, 'fixtures', name)
}

export function galleryFixtureBytes(name: string): Buffer {
  return readFileSync(galleryFixturePath(name))
}

/** The English text of the gallery's Strings table, keyed without the `string:` prefix (`mggl.empty`). */
export function galleryStrings(): Record<string, string> {
  const common = readFileSync(join(SPEC, 'common.md'), 'utf8')
  const strings: Record<string, string> = {}
  for (const match of common.matchAll(/^\| `string:(mggl\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

/** The numbers of the gallery's Values table, plus the parent's per-file limit the gallery cites. */
export const GALLERY_VALUES = {
  pageSize: 60,
  thumbMaxSide: 512,
  importMaxBytes: 4_294_967_296,
  importMaxEntries: 1000,
  exportMaxMemoryBytes: 268_435_456,
  mediaMaxBytes: 2_147_483_648,
  /** SF-4 (accepted): single-use download address lifetime. */
  downloadAddressS: 60,
  /** SF-4 (accepted): reusable view address lifetime. */
  viewAddressS: 600,
} as const

const CRITERION_ID = /\bMGGL-[CW]-\d{3}(?:\.\d+)?\b/g
const LEADING_IDS = /^(?:MGGL-[A-Z]-\d{3}(?:\.\d+)?,?\s+)+/

/** `<criterion IDs> vector:<file>/<case> <note>`: the IDs the note names, else the description's "Proves" list. */
export function galleryVectorTestName(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>): string {
  return `${galleryCaseCriteria(file, entry)} vector:${file.function}/${entry.id} ${entry.note.replace(LEADING_IDS, '')}`
}

export function galleryCaseCriteria(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>): string {
  const fromNote = entry.note.match(CRITERION_ID) ?? []
  if (fromNote.length > 0) return fromNote.join(' ')
  const proves = /Proves (.+?)(?: \(|\.\s|\.$|$)/.exec(file.description)?.[1] ?? ''
  return expandRanges(proves).join(' ')
}

/** "MGGL-C-042.1 to MGGL-C-042.9" spelled out, as the vector descriptions write ranges. */
function expandRanges(text: string): string[] {
  const ids: string[] = []
  for (const part of text.split(',')) {
    const range = /(MGGL-[CW]-\d{3})\.(\d+) to MGGL-[CW]-\d{3}\.(\d+)/.exec(part)
    if (range) {
      for (let n = Number(range[2]); n <= Number(range[3]); n++) ids.push(`${range[1]}.${n}`)
      continue
    }
    ids.push(...(part.match(CRITERION_ID) ?? []))
  }
  return ids
}
