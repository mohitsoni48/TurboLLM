// mgch_wait_display over the planned web/src/media/chat/wait-display.ts (plan section 2, WaitingNotice): the waiting
// text of a reply held while the chat model is swapped out, and a failure ahead as a notice, not as an end.
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

interface ModelWaitShown {
  waiting: boolean
  phase: 'idle' | 'running' | 'reloading'
  jobsLeft: number
  model: string
}

interface KeyedText {
  key: string
  args: Record<string, string | number>
}

interface WaitDisplay {
  text: KeyedText | null
  notices: KeyedText[]
  ended: boolean
}

type WaitDisplayOf = (wait: ModelWaitShown, failuresAhead: string[]) => WaitDisplay

interface VectorInput {
  wait: { waiting: boolean; phase: ModelWaitShown['phase']; jobs_left: number; model: string }
  failures_ahead?: string[]
}

const PLANNED_MODULES = import.meta.glob<{ waitDisplay?: WaitDisplayOf }>('./wait-display.ts')
const vectors = loadChatVectors<VectorInput, WaitDisplay>('mgch_wait_display')

async function plannedWaitDisplay(criteria: string): Promise<WaitDisplayOf> {
  const load = PLANNED_MODULES['./wait-display.ts']
  expect(load, `${criteria}: the planned seam web/src/media/chat/wait-display.ts is missing`).toBeDefined()
  const { waitDisplay } = await load()
  expect(waitDisplay, `${criteria}: web/src/media/chat/wait-display.ts has no exported function waitDisplay`).toBeTypeOf('function')
  return waitDisplay as WaitDisplayOf
}

describe('mgch_wait_display (web)', () => {
  for (const entry of vectors.cases) {
    it(chatVectorTestName(vectors, entry), async () => {
      const waitDisplay = await plannedWaitDisplay(chatCaseCriteria(vectors, entry))
      const { waiting, phase, jobs_left, model } = entry.input.wait

      const display = waitDisplay({ waiting, phase, jobsLeft: jobs_left, model }, entry.input.failures_ahead ?? [])

      expect({ text: display.text, notices: display.notices, ended: display.ended }).toEqual(entry.expect)
    })
  }
})
