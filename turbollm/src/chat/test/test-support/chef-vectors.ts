// The approved vector files, values and strings of chat-engine-fixes (specs/chat-engine-fixes/), read by every CHEF
// test so no expected value is written twice.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SPEC = fileURLToPath(new URL('../../../../../specs/chat-engine-fixes/', import.meta.url))

export interface ChefCase<I = Record<string, unknown>, E = Record<string, unknown>> {
  id: string
  note: string
  input: I
  expect: E
}

/** The cases of one vector file by its function name, for example `chef_reply_hold`. */
export function chefCases<I = Record<string, unknown>, E = Record<string, unknown>>(name: string): ChefCase<I, E>[] {
  const file = JSON.parse(readFileSync(join(SPEC, 'validation', 'vectors', `${name}.json`), 'utf8')) as { cases: ChefCase<I, E>[] }
  return file.cases
}

/** One case by ID; fails the test when the vector file lacks it. */
export function chefCase<I = Record<string, unknown>, E = Record<string, unknown>>(name: string, id: string): ChefCase<I, E> {
  const found = chefCases<I, E>(name).find((c) => c.id === id)
  if (!found) throw new Error(`vector ${name} has no case ${id}`)
  return found
}

function commonTable(prefix: 'value' | 'string'): Record<string, string> {
  const common = readFileSync(join(SPEC, 'common.md'), 'utf8')
  const rows: Record<string, string> = {}
  for (const match of common.matchAll(new RegExp(`^\\| \`${prefix}:(chef\\.[a-z_.]+)\` \\| (.+?) \\|`, 'gm'))) rows[match[1]] = match[2]
  return rows
}

/** `value:chef.<key>` of the Values table as a number, for example `chefValue('chef.tool_args.excerpt_chars')`. */
export function chefValue(key: string): number {
  const value = commonTable('value')[key]
  if (value === undefined) throw new Error(`common.md has no value:${key}`)
  return Number(value)
}

/** `string:chef.<key>` of the Strings table, with its `{placeholders}` left in. */
export function chefString(key: string): string {
  const text = commonTable('string')[key]
  if (text === undefined) throw new Error(`common.md has no string:${key}`)
  return text
}

/** A vector's argument text: a literal, or `{prefix, repeat, times}` spelled out. */
export function spelledText(text: string | { prefix: string; repeat: string; times: number }): string {
  return typeof text === 'string' ? text : text.prefix + text.repeat.repeat(text.times)
}
