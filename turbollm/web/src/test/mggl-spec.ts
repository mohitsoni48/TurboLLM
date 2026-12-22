// media-generation/gallery's approved text, test IDs and values, read from the spec so a test's expected text is
// never typed by hand: common.md's Strings table (`mggl.*`, beside the parent's `mgen.*` and the chat's `mgch.*`), the
// test IDs of validation/test-ids.json and the Values table. Sizes and counts are formatted with the platform's own
// Intl by the parent's size rule (MGEN-C-083.2: decimal kB, MB or GB, at most one decimal), as the checks' pass rules
// say, so the shared formatter's unit convention cannot change a verdict.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHAT_STRINGS } from './mgch-spec'
import { pseudoLocalised } from './mgen-spec-strings'

const GALLERY_SPEC = join(import.meta.dirname, '..', '..', '..', '..', 'specs', 'media-generation', 'gallery')

const OWN_STRINGS = readGalleryStrings(readFileSync(join(GALLERY_SPEC, 'common.md'), 'utf8'))

/** Every `string:mggl.*`, `string:mgch.*` and `string:mgen.*` key's English text, keyed without `string:`. */
export const GALLERY_STRINGS: Readonly<Record<string, string>> = { ...CHAT_STRINGS, ...OWN_STRINGS }

/** The `mggl.` keys alone. */
export const MGGL_KEYS: readonly string[] = Object.keys(OWN_STRINGS)

/** Every test ID the gallery flows select by. */
export const MGGL_TEST_IDS: ReadonlySet<string> = new Set(
  (JSON.parse(readFileSync(join(GALLERY_SPEC, 'validation', 'test-ids.json'), 'utf8')) as { ids: string[] }).ids,
)

/** `value:mggl.*` of common.md's Values table that the web flows use. */
export const MGGL_VALUES = readValues(readFileSync(join(GALLERY_SPEC, 'common.md'), 'utf8'))

function readGalleryStrings(markdown: string): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const match of markdown.matchAll(/^\| `string:(mggl\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  return strings
}

function readValues(markdown: string): { pageSize: number; prefetchScreens: number; importMaxBytes: number; importMaxEntries: number } {
  const value = (key: string): number => {
    const found = new RegExp(`^\\| \`value:${key.replace(/\./g, '\\.')}\` \\| (\\d+) \\|`, 'm').exec(markdown)
    if (!found) throw new Error(`common.md has no numeric value:${key}`)
    return Number(found[1])
  }
  return {
    pageSize: value('mggl.page_size'),
    prefetchScreens: value('mggl.prefetch_screens'),
    importMaxBytes: value('mggl.import.max_bytes'),
    importMaxEntries: value('mggl.import.max_entries'),
  }
}

/** The spec text of `key` (mggl, mgch or mgen) with its `{placeholders}` filled; fails on an unknown key or a missing
 *  value. */
export function galleryText(key: string, values: Record<string, string | number> = {}): string {
  const template = GALLERY_STRINGS[key]
  if (template === undefined) throw new Error(`no string ${key} in the gallery, chat or parent Strings tables`)
  return template.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    const value = values[name]
    if (value === undefined) throw new Error(`no value for {${name}} of ${key}`)
    return String(value)
  })
}

/** `galleryText` as a pattern whose placeholders match any text. */
export function galleryPattern(key: string): RegExp {
  const template = GALLERY_STRINGS[key]
  if (template === undefined) throw new Error(`no string ${key}`)
  const parts = template.split(/\{[a-z_]+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(parts.join('.+'))
}

/** A size as the locale shows it, by the parent's rule (MGEN-C-083.2), computed with the platform's Intl. */
export function localeSize(bytes: number, locale = 'en-US'): string {
  const units = [
    ['gigabyte', 1e9],
    ['megabyte', 1e6],
  ] as const
  const [unit, scale] = units.find(([, size]) => bytes >= size) ?? (['kilobyte', 1e3] as const)
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(bytes / scale)
}

/** A count as the locale shows it. */
export function localeCount(count: number, locale = 'en-US'): string {
  return new Intl.NumberFormat(locale).format(count)
}

/** The marker catalogue of flow:mggl-strings-from-keys: every `mggl.`, `mgch.` and `mgen.` key pseudo-localised,
 *  placeholders kept so the UI still fills them. */
export function markerCatalogue(): Record<string, string> {
  return Object.fromEntries(Object.entries(GALLERY_STRINGS).map(([key, text]) => [key, pseudoLocalised(text)]))
}

/** Whitespace collapsed, for comparing shown text with spec text. */
export function normalisedText(element: Element | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
}
