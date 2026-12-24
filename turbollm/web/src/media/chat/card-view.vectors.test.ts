// mgch_card_view over the planned web/src/media/chat/card-view.ts (plan section 2, GenerationCard): what a card shows
// for one job snapshot, for an owning part and for a fork's or an edit's copy (a reference part). Revision 20 (MGCH-C-039,
// plan section 2): the title follows the state and may be a keyed text (the state text with its args once the job
// ended otherwise than done); the vector names its key.
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

type JobState = 'queued' | 'starting' | 'freeing_gpu' | 'rendering' | 'saving' | 'done' | 'failed' | 'cancelled' | 'interrupted'

interface CardViewInput {
  kind: 'image' | 'video'
  job: { state: JobState; ahead?: number; step?: number; total?: number; model?: string; machine?: string; reason?: string }
  queuePhase: 'idle' | 'running' | 'reloading'
  linkDown: boolean
  partKind: 'owning' | 'reference'
}

interface KeyedText {
  key: string
  args: Record<string, string | number>
}

interface CardView {
  title: string | KeyedText
  text: KeyedText | null
  showsResult: boolean
  canCancel: boolean
  canRetry: boolean
}

interface VectorInput {
  kind: CardViewInput['kind']
  job: CardViewInput['job']
  queue_phase: CardViewInput['queuePhase']
  link_down?: boolean
  part?: CardViewInput['partKind']
}

interface VectorView {
  title: string
  text: KeyedText | null
  shows_result: boolean
  cancel: boolean
  retry: boolean
}

const PLANNED_MODULES = import.meta.glob<{ cardView?: (input: CardViewInput) => CardView }>('./card-view.ts')
const vectors = loadChatVectors<VectorInput, VectorView>('mgch_card_view')

async function plannedCardView(criteria: string): Promise<(input: CardViewInput) => CardView> {
  const load = PLANNED_MODULES['./card-view.ts']
  expect(load, `${criteria}: the planned seam web/src/media/chat/card-view.ts is missing`).toBeDefined()
  const { cardView } = await load()
  expect(cardView, `${criteria}: web/src/media/chat/card-view.ts has no exported function cardView`).toBeTypeOf('function')
  return cardView as (input: CardViewInput) => CardView
}

describe('mgch_card_view (web)', () => {
  for (const entry of vectors.cases) {
    it(chatVectorTestName(vectors, entry), async () => {
      const cardView = await plannedCardView(chatCaseCriteria(vectors, entry))
      const { kind, job, queue_phase, link_down, part } = entry.input

      const view = cardView({ kind, job, queuePhase: queue_phase, linkDown: link_down ?? false, partKind: part ?? 'owning' })

      const title = typeof view.title === 'string' ? view.title : view.title.key

      expect({ title, text: view.text, shows_result: view.showsResult, cancel: view.canCancel, retry: view.canRetry }).toEqual(entry.expect)
    })
  }
})
