// The approved vector files, values and strings of route-modules (specs/route-modules/), read by every RTMD test so no
// expected value is written twice.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url))
export const SPEC_DIR = join(REPO_ROOT, 'specs', 'route-modules')
const VECTORS_DIR = join(SPEC_DIR, 'validation', 'vectors')

export interface RtmdCase<I = Record<string, unknown>, E = Record<string, unknown>> {
  id: string
  note: string
  input: I
  expect: E
}

export interface RtmdVectorFile<I = Record<string, unknown>, E = Record<string, unknown>> {
  function: string
  description: string
  cases: RtmdCase<I, E>[]
}

/** Every vector file of the feature, sorted by file name. */
export function rtmdVectorFiles(): RtmdVectorFile[] {
  return readdirSync(VECTORS_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(VECTORS_DIR, name), 'utf8')) as RtmdVectorFile)
}

/** The cases of one vector file, for example `rtmd_send_refusal_order`. */
export function rtmdCases<I = Record<string, unknown>, E = Record<string, unknown>>(name: string): RtmdCase<I, E>[] {
  const file = JSON.parse(readFileSync(join(VECTORS_DIR, `${name}.json`), 'utf8')) as RtmdVectorFile<I, E>
  return file.cases
}

/** One case by ID; throws when the vector file lacks it. */
export function rtmdCase<I = Record<string, unknown>, E = Record<string, unknown>>(name: string, id: string): RtmdCase<I, E> {
  const found = rtmdCases<I, E>(name).find((c) => c.id === id)
  if (!found) throw new Error(`vector ${name} has no case ${id}`)
  return found
}

function commonTable(prefix: 'value' | 'string'): Record<string, string> {
  const common = readFileSync(join(SPEC_DIR, 'common.md'), 'utf8')
  const rows: Record<string, string> = {}
  const row = new RegExp(`^\\|\\s*\`${prefix}:(rtmd\\.[A-Za-z0-9_.]+)\`\\s*\\|\\s*(.*?)\\s*\\|`, 'gm')
  for (const match of common.matchAll(row)) rows[match[1]] = match[2]
  return rows
}

const MIB = 1024 * 1024
/** One term of `8 × 44 MiB + 64 MiB`: a number of MiB with an optional count. */
const MIB_TERM = /^(?:(\d+)\s*×\s*)?(\d+)\s*MiB$/

/** `value:<key>` as a number: a plain number, or a sum of MiB terms (`rtmd.send_body_max_bytes`). */
export function rtmdValue(key: string): number {
  const text = commonTable('value')[key]
  if (text === undefined) throw new Error(`common.md has no value:${key}`)
  if (/^\d+$/.test(text)) return Number(text)
  return text.split('+').reduce((sum, term) => {
    const parsed = MIB_TERM.exec(term.trim())
    if (!parsed) throw new Error(`value:${key} is not a number or a sum of MiB: ${text}`)
    return sum + Number(parsed[1] ?? 1) * Number(parsed[2]) * MIB
  }, 0)
}

/** `string:<key>` of the Strings table. */
export function rtmdString(key: string): string {
  const text = commonTable('string')[key]
  if (text === undefined) throw new Error(`common.md has no string:${key}`)
  return text
}
