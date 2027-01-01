// mgen_percent_display over the planned web/src/media/mgen-strings.ts: a shown percent is the whole number rounded
// down, so 100 appears only once rendering has finished, formatted for the locale.
import { describe, expect, it } from 'vitest'
import { caseCriteria, loadVectors, vectorTestName } from '../test/mgen-vectors'

type FormatWholePercent = (percent: number, locale: string) => string

const PLANNED_MODULES = import.meta.glob<{ formatWholePercent?: FormatWholePercent }>('./mgen-strings.ts')
const vectors = loadVectors<{ percent: number }, { shown: number }>('mgen_percent_display')

/** Locales whose percent text differs in sign placement and spacing, so the formatting is the locale's own. */
const LOCALES = ['en-US', 'de-DE', 'fr-FR', 'tr-TR']

async function plannedFormatWholePercent(criteria: string): Promise<FormatWholePercent> {
  const load = PLANNED_MODULES['./mgen-strings.ts']
  expect(load, `${criteria}: the planned seam web/src/media/mgen-strings.ts is missing`).toBeDefined()
  const { formatWholePercent } = await load()
  expect(formatWholePercent, `${criteria}: web/src/media/mgen-strings.ts has no exported function formatWholePercent`).toBeTypeOf(
    'function',
  )
  return formatWholePercent as FormatWholePercent
}

function localePercent(shown: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(shown / 100)
}

describe('mgen_percent_display (web)', () => {
  for (const entry of vectors.cases) {
    it(vectorTestName(vectors, entry), async () => {
      const formatWholePercent = await plannedFormatWholePercent(caseCriteria(vectors, entry))

      for (const locale of LOCALES) {
        expect(formatWholePercent(entry.input.percent, locale), locale).toBe(localePercent(entry.expect.shown, locale))
      }
    })
  }
})
