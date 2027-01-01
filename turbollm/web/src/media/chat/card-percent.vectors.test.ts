// mgch_card_percent over the planned web/src/media/chat/card-percent.ts (plan section 2, GenerationCard): the card's
// whole percent is the highest percent seen so far, rounded down, and the progress bar shows the same number.
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

interface CardPercent {
  /** The number the card's percent text shows. */
  shown: number
  /** The progress bar's value. */
  bar: number
}

type NextCardPercent = (previous: CardPercent | null, reported: number) => CardPercent

const PLANNED_MODULES = import.meta.glob<{ nextCardPercent?: NextCardPercent }>('./card-percent.ts')
const vectors = loadChatVectors<{ percents: number[] }, { shown: number[]; bar: number[] }>('mgch_card_percent')

async function plannedNextCardPercent(criteria: string): Promise<NextCardPercent> {
  const load = PLANNED_MODULES['./card-percent.ts']
  expect(load, `${criteria}: the planned seam web/src/media/chat/card-percent.ts is missing`).toBeDefined()
  const { nextCardPercent } = await load()
  expect(nextCardPercent, `${criteria}: web/src/media/chat/card-percent.ts has no exported function nextCardPercent`).toBeTypeOf('function')
  return nextCardPercent as NextCardPercent
}

describe('mgch_card_percent (web)', () => {
  for (const entry of vectors.cases) {
    it(chatVectorTestName(vectors, entry), async () => {
      const nextCardPercent = await plannedNextCardPercent(chatCaseCriteria(vectors, entry))
      const seen: CardPercent[] = []
      let current: CardPercent | null = null

      for (const reported of entry.input.percents) {
        current = nextCardPercent(current, reported)
        seen.push(current)
      }

      expect({ shown: seen.map((percent) => percent.shown), bar: seen.map((percent) => percent.bar) }).toEqual(entry.expect)
    })
  }
})
