// media-generation/chat's approved text, test IDs and vectors, read from the spec so a test's expected text is never
// typed by hand: common.md's Strings table (`mgch.*`, beside the parent's `mgen.*` of mgen-spec-strings.ts), the test
// IDs of validation/test-ids.json, the Values table, and the vector files with the test name format of the parent's
// vector tests: `<criterion IDs> vector:<file>/<case id> <note>` (MGCH-A-* IDs are not bound to the web target).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SPEC_STRINGS } from './mgen-spec-strings'

const CHAT_SPEC = join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'media-generation', 'chat')

/** Every `string:mgch.*` and `string:mgen.*` key's English text, keyed without `string:`. */
export const CHAT_STRINGS: Readonly<Record<string, string>> = {
  ...SPEC_STRINGS,
  ...readChatStrings(readFileSync(join(CHAT_SPEC, 'common.md'), 'utf8')),
}

/** Every test ID this feature's flows select by. */
export const MGCH_TEST_IDS: ReadonlySet<string> = new Set(
  (JSON.parse(readFileSync(join(CHAT_SPEC, 'validation', 'test-ids.json'), 'utf8')) as { ids: string[] }).ids,
)

/** `value:mgch.*` of common.md's Values table, in seconds. */
export const MGCH_VALUES = { waitPollS: 2, cardPollS: 2 } as const

function readChatStrings(markdown: string): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const match of markdown.matchAll(/^\| `string:(mgch\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

/** The spec text of `key` (mgch or mgen) with its `{placeholders}` filled; fails on an unknown key or missing value. */
export function chatText(key: string, values: Record<string, string | number> = {}): string {
  const template = CHAT_STRINGS[key]
  if (template === undefined) throw new Error(`no string ${key} in the chat or parent Strings tables`)
  return template.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const value = values[name]
    if (value === undefined) throw new Error(`no value for {${name}} of ${key}`)
    return String(value)
  })
}

/** `chatText` as a pattern whose placeholders match any text. */
export function chatPattern(key: string): RegExp {
  const template = CHAT_STRINGS[key]
  if (template === undefined) throw new Error(`no string ${key}`)
  const parts = template.split(/\{[a-z_]+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(parts.join('.+'))
}

export interface ChatVectorCase<I, E> {
  id: string
  note: string
  input: I
  expect: E
}

export interface ChatVectorFile<I, E> {
  function: string
  description: string
  cases: ChatVectorCase<I, E>[]
}

const CRITERION_ID = /\bMGCH-[A-Z]-\d{3}(?:\.\d+)?\b/g
const LEADING_IDS = /^(?:MGCH-[A-Z]-\d{3}(?:\.\d+)?,?\s+)+/

/** One chat vector file by its function name, for example `mgch_card_view`. */
export function loadChatVectors<I, E>(name: string): ChatVectorFile<I, E> {
  return JSON.parse(readFileSync(join(CHAT_SPEC, 'validation', 'vectors', `${name}.json`), 'utf8')) as ChatVectorFile<I, E>
}

/** The bound criterion IDs one case proves: those its note names, else the file's "Proves" list. */
export function chatCaseCriteria(file: ChatVectorFile<unknown, unknown>, entry: ChatVectorCase<unknown, unknown>): string {
  const fromNote = boundIds(entry.note)
  if (fromNote.length > 0) return fromNote.join(' ')
  const proves = /Proves ([^(]+)\(/.exec(file.description)
  if (!proves) throw new Error(`vector description has no Proves list: ${file.description}`)
  return boundIds(proves[1]).join(' ')
}

export function chatVectorTestName(file: ChatVectorFile<unknown, unknown>, entry: ChatVectorCase<unknown, unknown>): string {
  return `${chatCaseCriteria(file, entry)} vector:${file.function}/${entry.id} ${entry.note.replace(LEADING_IDS, '')}`.trim()
}

function boundIds(text: string): string[] {
  return (text.match(CRITERION_ID) ?? []).filter((id) => !id.startsWith('MGCH-A-'))
}

/** Bytes of a fixture of this feature (`input-second.png`, `output-wide-16x9.png`) or of the parent (`input-4x4.png`). */
export function fixtureFile(name: string, type = 'image/png'): File {
  const own = join(CHAT_SPEC, 'validation', 'fixtures', name)
  const parent = join(CHAT_SPEC, '..', 'validation', 'fixtures', name)
  let bytes: Buffer
  try {
    bytes = readFileSync(own)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    bytes = readFileSync(parent)
  }
  return new File([new Uint8Array(bytes)], name, { type })
}
