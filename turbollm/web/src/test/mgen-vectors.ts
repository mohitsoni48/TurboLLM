// The approved media generation vector files (specs/media-generation/validation/vectors/) for the web UI's vector
// tests, with the test name format the daemon's vector tests use: `<criterion IDs> vector:<file>/<case id> <note>`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const VECTORS = join(import.meta.dirname, '../../../../specs/media-generation/validation/vectors')
const CRITERION_ID = /\bMGEN-[A-Z]-\d{3}(?:\.\d+)?\b/g
const LEADING_IDS = /^(?:MGEN-[A-Z]-\d{3}(?:\.\d+)?\s+)+/

export interface VectorCase<I, E> {
  id: string
  note: string
  input: I
  expect: E
}

export interface VectorFile<I, E> {
  function: string
  description: string
  cases: VectorCase<I, E>[]
}

/** One vector file by its function name, for example `mgen_status_view`. */
export function loadVectors<I, E>(name: string): VectorFile<I, E> {
  return JSON.parse(readFileSync(join(VECTORS, `${name}.json`), 'utf8')) as VectorFile<I, E>
}

/** The criterion IDs of this target one case proves, space separated: those its note names, else the file's "Proves"
 *  list. Android-only IDs (`MGEN-A-*`) are not bound to the web target and never name a web test. */
export function caseCriteria(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>): string {
  const fromNote = boundIds(entry.note)
  if (fromNote.length > 0) return fromNote.join(' ')
  const proves = /Proves ([^(]+)\(/.exec(file.description)
  if (!proves) throw new Error(`vector description has no Proves list: ${file.description}`)
  return boundIds(proves[1]).join(' ')
}

function boundIds(text: string): string[] {
  return (text.match(CRITERION_ID) ?? []).filter((id) => !id.startsWith('MGEN-A-'))
}

/** The test name `<criterion IDs> vector:<file>/<case id> <note>`. */
export function vectorTestName(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>): string {
  return `${caseCriteria(file, entry)} vector:${file.function}/${entry.id} ${entry.note.replace(LEADING_IDS, '')}`
}
