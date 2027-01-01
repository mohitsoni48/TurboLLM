// The approved media-generation/gallery vector files (specs/media-generation/gallery/validation/vectors/) for the web
// UI's vector tests, named `<criterion IDs> vector:<file>/<case id> <note>` as the daemon's gallery vector tests are.
// Android-only IDs (`MGGL-A-*`) are not bound to the web target and never name a web test.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const VECTORS = join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'media-generation', 'gallery', 'validation', 'vectors')
const CRITERION_ID = /\bMGGL-[A-Z]-\d{3}(?:\.\d+)?\b/g
const LEADING_IDS = /^(?:MGGL-[A-Z]-\d{3}(?:\.\d+)?(?:\/\.\d+)*\s+)+/

export interface GalleryVectorCase<I, E> {
  id: string
  note: string
  input: I
  expect: E
}

export interface GalleryVectorFile<I, E> {
  function: string
  description: string
  cases: GalleryVectorCase<I, E>[]
}

export function loadGalleryVectors<I, E>(name: string): GalleryVectorFile<I, E> {
  return JSON.parse(readFileSync(join(VECTORS, `${name}.json`), 'utf8')) as GalleryVectorFile<I, E>
}

/** `<criterion IDs> vector:<file>/<case id> <note>`: the web IDs the note names, else the description's engineering
 *  criterion (the one in parentheses after its "Proves" list). */
export function galleryVectorName(file: GalleryVectorFile<unknown, unknown>, entry: GalleryVectorCase<unknown, unknown>): string {
  const named = webIds(entry.note)
  const ids = named.length > 0 ? named : webIds(/\((MGGL-C-1\d\d)\)/.exec(file.description)?.[1] ?? '')
  return `${ids.join(' ')} vector:${file.function}/${entry.id} ${entry.note.replace(LEADING_IDS, '')}`
}

function webIds(text: string): string[] {
  return (text.match(CRITERION_ID) ?? []).filter((id) => !id.startsWith('MGGL-A-'))
}
