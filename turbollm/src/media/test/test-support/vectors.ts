// The approved vector files and fixtures of the media generation parent (specs/media-generation/validation/).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const VALIDATION = fileURLToPath(new URL('../../../../../specs/media-generation/validation/', import.meta.url))

export interface VectorCase<I = Record<string, unknown>, E = Record<string, unknown>> {
  id: string
  note: string
  input: I
  expect: E
}

export interface VectorFile<I = Record<string, unknown>, E = Record<string, unknown>> {
  function: string
  description: string
  cases: VectorCase<I, E>[]
}

/** One vector file by its function name, for example `mgen_job_state`. */
export function loadVectors<I = Record<string, unknown>, E = Record<string, unknown>>(name: string): VectorFile<I, E> {
  return JSON.parse(readFileSync(join(VALIDATION, 'vectors', `${name}.json`), 'utf8')) as VectorFile<I, E>
}

/** Absolute path of a committed fixture file, for example `output-with-metadata.png`. */
export function fixturePath(name: string): string {
  return join(VALIDATION, 'fixtures', name)
}

/** The bytes of a committed fixture file. */
export function fixtureBytes(name: string): Buffer {
  return readFileSync(fixturePath(name))
}

/** The English text of common.md's Strings table, keyed without the `string:` prefix (`mgen.error.queue_full`). */
export function specStrings(): Record<string, string> {
  const common = readFileSync(join(VALIDATION, '..', 'common.md'), 'utf8')
  const strings: Record<string, string> = {}
  for (const match of common.matchAll(/^\| `string:(mgen\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

/** The numbers of common.md's Values table this target's tests use. */
export const MGEN_VALUES = {
  queueMaxJobs: 50,
  startTimeoutS: 120,
  previewMaxPerS: 2,
  inputMaxBytes: 26_214_400,
  inputMaxSide: 8192,
  promptMaxChars: 8000,
  mediaMaxBytes: 2_147_483_648,
  failureDetailMaxChars: 500,
  seedMax: 4_294_967_295,
} as const
