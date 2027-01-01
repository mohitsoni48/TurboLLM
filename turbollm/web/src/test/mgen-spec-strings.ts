// The media generation parent's approved text, read from the spec so a test's expected text is never typed by hand:
// common.md's Strings table (English), the test IDs of validation/test-ids.json, and the locale formatting rules
// of MGEN-C-083 and MGEN-C-085 computed with the platform's own Intl, as the checks' Observed lines describe.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SPEC_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'media-generation')

/** The English text of every `string:mgen.*` key of common.md, keyed without the `string:` prefix. */
export const SPEC_STRINGS: Readonly<Record<string, string>> = readStringsTable(readFileSync(join(SPEC_DIR, 'common.md'), 'utf8'))

/** Every test ID the parent's flows select by. */
export const MGEN_TEST_IDS: ReadonlySet<string> = new Set(
  (JSON.parse(readFileSync(join(SPEC_DIR, 'validation', 'test-ids.json'), 'utf8')) as { ids: string[] }).ids,
)

function readStringsTable(markdown: string): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const match of markdown.matchAll(/^\| `string:(mgen\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

/** The spec text of `key` with its `{placeholders}` filled; fails loudly on an unknown key or a missing value. */
export function specText(key: string, values: Record<string, string | number> = {}): string {
  const template = SPEC_STRINGS[key]
  if (template === undefined) throw new Error(`common.md has no string ${key}`)
  return template.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const value = values[name]
    if (value === undefined) throw new Error(`no value for {${name}} of ${key}`)
    return String(value)
  })
}

/** `specText` as a pattern whose placeholders match any text, for a line that fills them with locale output. */
export function specPattern(key: string): RegExp {
  const template = SPEC_STRINGS[key]
  if (template === undefined) throw new Error(`common.md has no string ${key}`)
  const parts = template.split(/\{[a-z_]+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(parts.join('.+'))
}

/** MGEN-C-085: a shown percent is the whole number the value rounds down to, in the locale's percent format. */
export function wholePercent(percent: number, locale = 'en-US'): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(Math.floor(percent) / 100)
}

/** The pseudo-locale wrapping of inspect:mgen-status-strings-from-keys: markers around the text, lengthened by a
 *  third, with the placeholders kept so the UI still fills them. */
export function pseudoLocalised(text: string): string {
  return `⟦${text}${'~'.repeat(Math.ceil(text.length / 3))}⟧`
}

/** The text left once every marked (pseudo-locale) span is removed, innermost first, as a filled placeholder can
 *  hold another marked string. */
export function unmarkedText(text: string): string {
  let rest = text
  for (let previous = ''; previous !== rest; ) {
    previous = rest
    rest = rest.replace(/⟦[^⟦⟧]*⟧/g, ' ')
  }
  return rest
}
