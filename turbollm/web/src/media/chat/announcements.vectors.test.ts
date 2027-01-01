// mgch_announcements over the planned web/src/media/chat/announcements.ts (plan section 2, GenerationCard): the card's
// polite live region speaks on a stage change and on the job's end only, never for a step, and once for an end.
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

interface CardEvent {
  state: string
  step?: number
}

interface Announcement {
  state: string
  politeness: 'polite' | 'assertive'
}

type CardAnnouncements = (events: CardEvent[]) => Announcement[]

const PLANNED_MODULES = import.meta.glob<{ cardAnnouncements?: CardAnnouncements }>('./announcements.ts')
const vectors = loadChatVectors<{ events: CardEvent[] }, { announcements: Announcement[] }>('mgch_announcements')

async function plannedCardAnnouncements(criteria: string): Promise<CardAnnouncements> {
  const load = PLANNED_MODULES['./announcements.ts']
  expect(load, `${criteria}: the planned seam web/src/media/chat/announcements.ts is missing`).toBeDefined()
  const { cardAnnouncements } = await load()
  expect(cardAnnouncements, `${criteria}: web/src/media/chat/announcements.ts has no exported function cardAnnouncements`).toBeTypeOf('function')
  return cardAnnouncements as CardAnnouncements
}

describe('mgch_announcements (web)', () => {
  for (const entry of vectors.cases) {
    it(chatVectorTestName(vectors, entry), async () => {
      const cardAnnouncements = await plannedCardAnnouncements(chatCaseCriteria(vectors, entry))

      expect({ announcements: cardAnnouncements(entry.input.events) }).toEqual(entry.expect)
    })
  }
})
