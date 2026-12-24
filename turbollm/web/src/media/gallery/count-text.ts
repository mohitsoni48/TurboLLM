// Counts worded for their number (MGGL-C-062, MGGL-C-109): the one lookup every gallery count string goes through, for
// the screen and the live region alike. A catalogue value holds one form per plural category, written as the spec
// writes it (`one: … / other: …`); the form is picked by the locale's plural category of the number, then the number
// is filled in the locale's format. A value with no forms serves every number. Pure.
import { fillTemplate } from '../mgen-strings'

/** The placeholders that carry the counted number: `{count}`, or `{seconds}` for a video's length. */
const COUNTED_PLACEHOLDERS = ['count', 'seconds'] as const

const FORM = /^(zero|one|two|few|many|other): ([\s\S]*)$/

/** The text of a count key for `count`, bound to a catalogue and a locale (useMgglCountText). */
export type MgglCountText = (key: string, count: number, values?: Record<string, string | number>) => string

/** The plural category the locale's rules give `count`. */
export function pluralCategory(count: number, locale: string): Intl.LDMLPluralRule {
  return new Intl.PluralRules(locale).select(count)
}

/** The text of `key` for `count`: the form of its plural category (or `other` when the value lacks it), with the
 *  number and `values` filled. `lookup` answers the catalogue's raw value of a key, its placeholders unfilled. */
export function countText(
  lookup: (key: string) => string,
  key: string,
  count: number,
  values: Record<string, string | number>,
  locale: string,
): string {
  const form = formFor(lookup(key), pluralCategory(count, locale))
  const number = new Intl.NumberFormat(locale).format(count)
  const counted = Object.fromEntries(COUNTED_PLACEHOLDERS.map((name) => [name, number]))
  return fillTemplate(form, { ...values, ...counted })
}

function formFor(value: string, category: Intl.LDMLPluralRule): string {
  const forms = pluralForms(value)
  if (forms === null) return value
  return forms.get(category) ?? forms.get('other') ?? value
}

/** The forms of a catalogue value by category, or null for a value written without forms. */
function pluralForms(value: string): Map<string, string> | null {
  const forms = new Map<string, string>()
  for (const part of value.split(' / ')) {
    const found = FORM.exec(part)
    if (found === null) return null
    forms.set(found[1], found[2])
  }
  return forms
}
