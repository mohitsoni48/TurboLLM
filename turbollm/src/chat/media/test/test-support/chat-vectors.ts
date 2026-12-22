// The approved vector files, fixtures and strings of media-generation/chat (specs/media-generation/chat/), with the
// test name format of the parent's vector tests: `<criterion IDs> vector:<file>/<case id> <note>`. Android-only IDs
// (MGCH-A-*) are not bound to the web-typescript target and never name a test here.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { specStrings } from '../../../../media/test/test-support/vectors'

const CHAT_SPEC = fileURLToPath(new URL('../../../../../../specs/media-generation/chat/', import.meta.url))

export interface ChatVectorCase<I = Record<string, unknown>, E = Record<string, unknown>> {
  id: string
  note: string
  input: I
  expect: E
}

export interface ChatVectorFile<I = Record<string, unknown>, E = Record<string, unknown>> {
  function: string
  description: string
  cases: ChatVectorCase<I, E>[]
}

const CRITERION_ID = /\bMGCH-[A-Z]-\d{3}(?:\.\d+)?\b/g
const LEADING_IDS = /^(?:MGCH-[A-Z]-\d{3}(?:\.\d+)?,?\s+)+/

/** One chat vector file by its function name, for example `mgch_tool_offer`. */
export function loadChatVectors<I = Record<string, unknown>, E = Record<string, unknown>>(name: string): ChatVectorFile<I, E> {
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

/** `<criterion IDs> vector:<file>/<case id> <note>`. */
export function chatVectorTestName(file: ChatVectorFile<unknown, unknown>, entry: ChatVectorCase<unknown, unknown>): string {
  return `${chatCaseCriteria(file, entry)} vector:${file.function}/${entry.id} ${entry.note.replace(LEADING_IDS, '')}`.trim()
}

function boundIds(text: string): string[] {
  return (text.match(CRITERION_ID) ?? []).filter((id) => !id.startsWith('MGCH-A-'))
}

/** Absolute path of a fixture of this feature's validation folder (`input-second.png`, `output-wide-16x9.png`). */
export function chatFixturePath(name: string): string {
  return join(CHAT_SPEC, 'validation', 'fixtures', name)
}

export function chatFixtureBytes(name: string): Buffer {
  return readFileSync(chatFixturePath(name))
}

/** The English text of this feature's Strings table (`mgch.*`) and the parent's (`mgen.*`), keyed without `string:`. */
export function chatStrings(): Record<string, string> {
  const common = readFileSync(join(CHAT_SPEC, 'common.md'), 'utf8')
  const strings: Record<string, string> = { ...specStrings() }
  for (const match of common.matchAll(/^\| `string:(mgch\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

/** `string:<key>` with its `{placeholders}` filled. */
export function chatText(key: string, args: Record<string, string | number> = {}): string {
  const template = chatStrings()[key]
  if (template === undefined) throw new Error(`no string ${key} in the chat or parent Strings tables`)
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in args ? String(args[name]) : whole))
}

/** `value:mgch.*` of common.md's Values table. */
export const MGCH_VALUES = { waitPollS: 2, cardPollS: 2 } as const
