// The approved vector files of error surfacing (the feature's validation/vectors folder). Each case's expect is the
// reference's answer for its input, so a check compares what it observed with the case, never with a copy of the
// reference logic.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url))
const VECTORS = join(REPO_ROOT, 'specs', 'error-surfacing', 'validation', 'vectors')

export interface ErrsCase<I, E> {
  id: string
  note: string
  input: I
  expect: E
}

export interface ErrsVectorFile<I, E> {
  function: string
  description: string
  cases: ErrsCase<I, E>[]
}

export function loadErrsVectors<I, E>(name: string): ErrsVectorFile<I, E> {
  return JSON.parse(readFileSync(join(VECTORS, `${name}.json`), 'utf8')) as ErrsVectorFile<I, E>
}

/** The case `id` of `file`, failing when the approved file no longer has it. */
export function errsCase<I, E>(file: ErrsVectorFile<I, E>, id: string): ErrsCase<I, E> {
  const found = file.cases.find((entry) => entry.id === id)
  if (!found) throw new Error(`vector ${file.function} has no case ${id}`)
  return found
}
