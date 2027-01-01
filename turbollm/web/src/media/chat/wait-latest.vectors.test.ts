// mgch_wait_latest over the planned web/src/media/chat/wait-latest.ts (plan section 2, WaitingNotice): between the
// model wait reads and the event stream, the newest observation is what the waiting reply shows.
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

interface WaitObservation {
  source: 'event' | 'poll'
  observedAt: number
  jobsLeft: number
  phase: 'idle' | 'running' | 'reloading'
}

type LatestWait = (observations: WaitObservation[]) => { jobsLeft: number; phase: WaitObservation['phase'] }

interface VectorObservation {
  source: WaitObservation['source']
  observed_at: number
  jobs_left: number
  phase: WaitObservation['phase']
}

const PLANNED_MODULES = import.meta.glob<{ latestWait?: LatestWait }>('./wait-latest.ts')
const vectors = loadChatVectors<{ observations: VectorObservation[] }, { shown: { jobs_left: number; phase: string } }>('mgch_wait_latest')

async function plannedLatestWait(criteria: string): Promise<LatestWait> {
  const load = PLANNED_MODULES['./wait-latest.ts']
  expect(load, `${criteria}: the planned seam web/src/media/chat/wait-latest.ts is missing`).toBeDefined()
  const { latestWait } = await load()
  expect(latestWait, `${criteria}: web/src/media/chat/wait-latest.ts has no exported function latestWait`).toBeTypeOf('function')
  return latestWait as LatestWait
}

describe('mgch_wait_latest (web)', () => {
  for (const entry of vectors.cases) {
    it(chatVectorTestName(vectors, entry), async () => {
      const latestWait = await plannedLatestWait(chatCaseCriteria(vectors, entry))
      const observations = entry.input.observations.map(({ source, observed_at, jobs_left, phase }) => ({ source, observedAt: observed_at, jobsLeft: jobs_left, phase }))

      const shown = latestWait(observations)

      expect({ shown: { jobs_left: shown.jobsLeft, phase: shown.phase } }).toEqual(entry.expect)
    })
  }
})
