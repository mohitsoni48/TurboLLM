// Count strings are worded for their number (MGGL-C-062, MGGL-C-109): one lookup picks the form of the locale's plural
// category of the number from the catalogue value as the spec writes it (`one: … / other: …`), then fills the number
// in the locale's format. Vector mggl_count_text against count-text.ts (plan section 2, new modules), and the plural
// probe of inspect:mggl-plural-lookup: pl-PL's categories (the source scan and the app run are in
// gallery-plural-lookup.test.tsx).
//
// Interface this test fixes for the implementer (plan section 2):
//   pluralCategory(count: number, locale: string): Intl.LDMLPluralRule
//   countText(lookup: (key: string) => string, key: string, count: number, values: Record<string, string | number>,
//             locale: string): string
// `lookup` answers the catalogue's raw value of a key (its forms unfilled); `count` fills `{count}` or `{seconds}`.
import { describe, expect, it } from 'vitest'
import { GALLERY_STRINGS } from '../../test/mggl-spec'
import { galleryVectorName, loadGalleryVectors } from '../../test/mggl-vectors'
import { countText, pluralCategory } from './count-text'

interface CountInput {
  key: string
  params: Record<string, string | number>
}

interface CountExpect {
  category: Intl.LDMLPluralRule
  text: string
}

const vectors = loadGalleryVectors<CountInput, CountExpect>('mggl_count_text')
const specLookup = (key: string): string => {
  const value = GALLERY_STRINGS[key]
  if (value === undefined) throw new Error(`no spec string ${key}`)
  return value
}

function split(params: CountInput['params']): { count: number; values: Record<string, string | number> } {
  const { count, seconds, ...values } = params
  const counted = count ?? seconds
  if (typeof counted !== 'number') throw new Error('a count vector names no number')
  return { count: counted, values }
}

describe('mggl_count_text', () => {
  for (const entry of vectors.cases) {
    it(galleryVectorName(vectors, entry), () => {
      const { count, values } = split(entry.input.params)
      expect(pluralCategory(count, 'en-US')).toBe(entry.expect.category)
      expect(countText(specLookup, entry.input.key, count, values, 'en-US')).toBe(entry.expect.text)
    })
  }
})

describe('inspect:mggl-plural-lookup', () => {
  const probe = (key: string) => `one: [${key}:one {count}] / few: [${key}:few {count}] / many: [${key}:many {count}] / other: [${key}:other {count}]`

  it('MGGL-C-109 the category comes from the locale: pl-PL gives one, few, many and few for 1, 2, 5 and 22', () => {
    expect([1, 2, 5, 22].map((count) => pluralCategory(count, 'pl-PL'))).toEqual(['one', 'few', 'many', 'few'])
    expect([1, 2, 5, 22].map((count) => countText(probe, 'mggl.result_count', count, {}, 'pl-PL'))).toEqual([
      '[mggl.result_count:one 1]',
      '[mggl.result_count:few 2]',
      '[mggl.result_count:many 5]',
      '[mggl.result_count:few 22]',
    ])
  })

  it('MGGL-C-109 a missing category falls back to other, and a value with no forms serves every number', () => {
    expect(countText(() => 'one: {count} item / other: {count} items', 'mggl.result_count', 5, {}, 'pl-PL')).toBe('5 items')
    expect(countText(() => '⟦{count} items~~~⟧', 'mggl.result_count', 1, {}, 'en-US')).toBe('⟦1 items~~~⟧')
  })
})
