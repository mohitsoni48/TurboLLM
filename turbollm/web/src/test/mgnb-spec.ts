// media-generation/nsfw-blur's approved text and vectors, read from the spec so no expected text is typed by hand:
// common.md's Strings table and validation/vectors/. Test names of
// vector cases follow the parent's format, `<criterion IDs> vector:<file>/<case id> <note>`; Android-only IDs
// (`MGNB-A-*`) are not bound to the web target and never name a web test.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pseudoLocalised } from './mgen-spec-strings'
import { GALLERY_STRINGS } from './mggl-spec'

const NSFW_SPEC = join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'media-generation', 'nsfw-blur')
const COMMON = readFileSync(join(NSFW_SPEC, 'common.md'), 'utf8')

/** Every `string:mgnb.*` key's English text, keyed without `string:`. */
export const MGNB_STRINGS: Readonly<Record<string, string>> = readStrings(COMMON)

function readStrings(markdown: string): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const match of markdown.matchAll(/^\| `string:(mgnb\.[a-z0-9_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

/** The spec text of `key` with its `{placeholders}` filled; fails on an unknown key or a missing value. */
export function blurText(key: string, values: Record<string, string | number> = {}): string {
  const template = MGNB_STRINGS[key]
  if (template === undefined) throw new Error(`nsfw-blur common.md has no string ${key}`)
  return template.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const value = values[name]
    if (value === undefined) throw new Error(`no value for {${name}} of ${key}`)
    return String(value)
  })
}

/** The accessible name of a blurred item: `mgnb.a11y.hidden` with its type word and overlay text. */
export function hiddenName(type: 'image' | 'video', overlayKey: string): string {
  return blurText('mgnb.a11y.hidden', { type: blurText(`mgnb.a11y.type_${type}`), reason: blurText(overlayKey) })
}

/** A count as the locale shows it. */
export function localeCount(count: number, locale = 'en-US'): string {
  return new Intl.NumberFormat(locale).format(count)
}

/** The marker catalogue of inspect:mgnb-strings-from-keys: every `mgnb.` key and every key of the surfaces it sits in
 *  (gallery, chat and parent) pseudo-localised, placeholders kept so the UI still fills them. */
export function markerCatalogue(): Record<string, string> {
  return Object.fromEntries(Object.entries({ ...GALLERY_STRINGS, ...MGNB_STRINGS }).map(([key, text]) => [key, pseudoLocalised(text)]))
}

const VECTORS = join(NSFW_SPEC, 'validation', 'vectors')
const CRITERION_ID = /\bMGNB-[A-Z]-\d{3}(?:\.\d+)?\b/g
const LEADING_IDS = /^(?:MGNB-[A-Z]-\d{3}(?:\.\d+)?\s+)+/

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

/** One vector file by its function name, for example `mgnb_blur_decision`. */
export function loadVectors<I, E>(name: string): VectorFile<I, E> {
  return JSON.parse(readFileSync(join(VECTORS, `${name}.json`), 'utf8')) as VectorFile<I, E>
}

/** The test name `<criterion IDs> vector:<file>/<case id> <note>`: the web criterion IDs the note names, else those of
 *  the file's "Proves" sentence. */
export function vectorTestName(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>): string {
  const fromNote = webIds(entry.note)
  const ids = fromNote.length > 0 ? fromNote : webIds(/Proves (.+?)\(/.exec(file.description)?.[1] ?? '')
  if (ids.length === 0) throw new Error(`vector ${entry.id} names no web criterion`)
  return `${ids.join(' ')} vector:${file.function}/${entry.id} ${entry.note.replace(LEADING_IDS, '')}`
}

function webIds(text: string): string[] {
  return (text.match(CRITERION_ID) ?? []).filter((id) => !id.startsWith('MGNB-A-'))
}
