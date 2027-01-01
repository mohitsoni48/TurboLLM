// The approved validation of media-generation/api (specs/media-generation/api/): its vector files, its Strings and
// Values tables, and trace.md, which names the criteria each vector case serves, so every vector test name carries the
// criterion IDs a report maps back to.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { specStrings } from '../../../test/test-support/vectors'

const API_SPEC = fileURLToPath(new URL('../../../../../../specs/media-generation/api/', import.meta.url))

export interface ApiVectorCase<I = Record<string, unknown>, E = Record<string, unknown>> {
  id: string
  note: string
  input: I
  expect: E
}

export interface ApiVectorFile<I = Record<string, unknown>, E = Record<string, unknown>> {
  function: string
  description: string
  cases: ApiVectorCase<I, E>[]
}

/** One vector file of the API sub-feature by its function name, for example `mgap_route`. */
export function loadApiVectors<I = Record<string, unknown>, E = Record<string, unknown>>(name: string): ApiVectorFile<I, E> {
  return JSON.parse(readFileSync(join(API_SPEC, 'validation', 'vectors', `${name}.json`), 'utf8')) as ApiVectorFile<I, E>
}

const BOUND_ID = /\bMGAP-C-\d{3}(?:\.\d+)?\b/g

/** The criterion IDs of this target a vector case proves: those its note names, else the requirement trace.md traces
 *  the case to. Android-only IDs (`MGAP-A-*`) are not bound to web-typescript and never name a test here. */
export function apiCaseCriteria(file: ApiVectorFile<unknown, unknown>, entry: ApiVectorCase<unknown, unknown>): string {
  const fromNote = entry.note.match(BOUND_ID) ?? []
  if (fromNote.length > 0) return [...new Set(fromNote)].join(' ')
  const traced = traceOf(`vector:${file.function}/${entry.id}`)
  if (traced.length === 0) throw new Error(`trace.md traces no MGAP-C requirement to vector:${file.function}/${entry.id}`)
  return traced.join(' ')
}

/** `<criterion IDs> vector:<file>/<case id> <note>`. */
export function apiVectorTestName(file: ApiVectorFile<unknown, unknown>, entry: ApiVectorCase<unknown, unknown>): string {
  const note = entry.note.replace(/^(?:MGAP-[AC]-\d{3}(?:\.\d+)?\s+)+/, '')
  return `${apiCaseCriteria(file, entry)} vector:${file.function}/${entry.id} ${note}`
}

function traceOf(ref: string): string[] {
  const trace = readFileSync(join(API_SPEC, 'validation', 'trace.md'), 'utf8')
  const ids: string[] = []
  for (const line of trace.split('\n')) {
    const match = /^- (MGAP-C-\d{3}): (.+)$/.exec(line)
    if (match?.[2].split(', ').includes(ref)) ids.push(match[1])
  }
  return ids
}

/** The English text of the API's Strings table (`mgap.*`) and the parent's (`mgen.*`), keyed without `string:`. */
export function apiStrings(): Record<string, string> {
  const common = readFileSync(join(API_SPEC, 'common.md'), 'utf8')
  const strings: Record<string, string> = { ...specStrings() }
  for (const match of common.matchAll(/^\| `string:(mgap\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

/** Fills `{name}` placeholders of a spec string. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole)
}

/** The numbers of the API's Values table these tests use. */
export const MGAP_VALUES = {
  keepaliveS: 10,
  idempotencyKeyMaxChars: 255,
} as const
