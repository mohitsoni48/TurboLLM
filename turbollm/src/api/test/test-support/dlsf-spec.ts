// The downloads-safety spec's own tables and vectors, read where the owner approved them (specs/downloads-safety), so
// a test never restates a string, a value or a vector case.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SPEC = join(import.meta.dirname, '..', '..', '..', '..', '..', 'specs', 'downloads-safety')

/** The English text of common.md's `string:dlsf.*` row named `key` (without the `string:` prefix). */
export function dlsfString(key: string): string {
  return tableCell(`string:${key}`)
}

/** The number of common.md's `value:dlsf.*` row named `key` (without the `value:` prefix). */
export function dlsfValue(key: string): number {
  const cell = tableCell(`value:${key}`)
  const value = Number(cell)
  if (!Number.isFinite(value)) throw new Error(`value:${key} is not a number: ${cell}`)
  return value
}

export type RunLogAddressEvent = { at: number; op: 'get' | 'revoke_key' | 'restart' }

export interface RunLogAddressCase {
  id: string
  note: string
  input: { issued_at: number; bound_to: 'owner' | 'api_key'; events: RunLogAddressEvent[] }
  expect: { answers: Array<'file' | 'not_found'> }
}

/** Every case of validation/vectors/dlsf_run_log_address.json. */
export function runLogAddressCases(): RunLogAddressCase[] {
  const vectors = JSON.parse(readFileSync(join(SPEC, 'validation', 'vectors', 'dlsf_run_log_address.json'), 'utf8')) as { cases: RunLogAddressCase[] }
  return vectors.cases
}

function tableCell(name: string): string {
  const common = readFileSync(join(SPEC, 'common.md'), 'utf8')
  for (const line of common.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim())
    if (cells[1] === `\`${name}\``) return cells[2]
  }
  throw new Error(`${name} is not in specs/downloads-safety/common.md`)
}
