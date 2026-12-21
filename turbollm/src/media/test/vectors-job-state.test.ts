// mgen_job_state over the planned domain/job-state.ts: one owner folds the events from `queued`; end states absorb.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

type JobEvent = 'start' | 'free_gpu' | 'render' | 'save' | 'done' | 'fail' | 'cancel' | 'backend_progress' | 'backend_output'
type ApplyJobEvent = (state: string, event: JobEvent) => { state: string; changed: boolean; interruptBackend: boolean }

interface JobOutcome {
  state: string
  history: string[]
  backend_interrupts: number
  has_media: boolean
  cancel_answers: string[]
}

const vectors = loadVectors<{ events: JobEvent[] }, JobOutcome>('mgen_job_state')

function foldEvents(applyJobEvent: ApplyJobEvent, events: JobEvent[]): JobOutcome {
  const outcome: JobOutcome = { state: 'queued', history: ['queued'], backend_interrupts: 0, has_media: false, cancel_answers: [] }
  for (const event of events) {
    const step = applyJobEvent(outcome.state, event)
    if (step.changed) outcome.history.push(step.state)
    if (step.interruptBackend) outcome.backend_interrupts += 1
    if (event === 'cancel') outcome.cancel_answers.push(step.state)
    outcome.state = step.state
  }
  outcome.has_media = outcome.state === 'done'
  return outcome
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const applyJobEvent = await seamFunction<ApplyJobEvent>('media/domain/job-state.ts', 'applyJobEvent', caseCriteria(vectors, entry))

    assert.deepEqual(foldEvents(applyJobEvent, entry.input.events), entry.expect)
  })
}
