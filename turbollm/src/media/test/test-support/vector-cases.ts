// Naming and input expansion shared by the vector tests (vectors-*.test.ts), so every test name carries the criterion
// IDs a report maps back to, and every `{repeat, times}` text in a vector input is built the same way.
import assert from 'node:assert/strict'
import { loadSeam } from './seam'
import type { VectorCase, VectorFile } from './vectors'

/** The named class export of a planned module, failing with the seam and the criterion when it is missing. */
export async function seamClass<C>(relative: string, name: string, criterion: string): Promise<C> {
  const mod = await loadSeam<Record<string, unknown>>(relative, criterion)
  assert.equal(typeof mod[name], 'function', `${criterion}: turbollm/src/${relative} has no exported class ${name}`)
  return mod[name] as C
}

const CRITERION_ID = /\bMGEN-[A-Z]-\d{3}(?:\.\d+)?\b/g
const LEADING_IDS = /^(?:MGEN-[A-Z]-\d{3}(?:\.\d+)?\s+)+/

/** The test name `<criterion IDs> vector:<file>/<case id> <note>`. The IDs come from the case note, else from the
 *  file description's "Proves" list; `label` (for example "judge self-check") goes before the note. */
export function vectorTestName(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>, label?: string): string {
  const note = entry.note.replace(LEADING_IDS, '')
  const described = label ? `${label}: ${note}` : note
  return `${caseCriteria(file, entry)} vector:${file.function}/${entry.id} ${described}`
}

/** The criterion IDs of this target one case proves, space separated: those its note names, else the file's "Proves"
 *  list. Android-only IDs (`MGEN-A-*`) are not bound to the web-typescript target and never name a test here. */
export function caseCriteria(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>): string {
  const fromNote = boundIds(entry.note)
  return (fromNote.length > 0 ? fromNote : provenCriteria(file.description)).join(' ')
}

/** The bound criterion IDs of a description's "Proves A, B, C (D)." sentence, without the parenthesised parents. */
export function provenCriteria(description: string): string[] {
  const proves = /Proves ([^(]+)\(/.exec(description)
  if (!proves) throw new Error(`vector description has no Proves list: ${description}`)
  return boundIds(proves[1])
}

function boundIds(text: string): string[] {
  return (text.match(CRITERION_ID) ?? []).filter((id) => !id.startsWith('MGEN-A-'))
}

/** A vector text field: plain, or `{repeat, times}` for a long text. */
export type VectorText = string | { repeat: string; times: number }

/** The text a vector text field stands for. */
export function vectorText(value: VectorText): string {
  return typeof value === 'string' ? value : value.repeat.repeat(value.times)
}
