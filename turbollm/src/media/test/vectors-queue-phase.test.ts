// mgen_queue_phase over the planned domain/queue-phase.ts: the phase is held by the queue, each change is sent.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { caseCriteria, seamClass, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

type QueuePhase = 'idle' | 'running' | 'reloading'
type QueuePhaseEvent = 'submit' | 'end' | 'gate_acquire' | 'gate_release' | 'model_loaded' | 'reload_failed'

interface QueuePhaseTracker {
  apply(event: QueuePhaseEvent): { phase: QueuePhase; changed: boolean }
}

type QueuePhaseTrackerClass = new (options: { swaps: boolean }) => QueuePhaseTracker

const vectors = loadVectors<{ swaps: boolean; events: QueuePhaseEvent[] }, { phases: QueuePhase[]; sent: QueuePhase[] }>(
  'mgen_queue_phase',
)

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const QueuePhaseTracker = await seamClass<QueuePhaseTrackerClass>(
      'media/domain/queue-phase.ts',
      'QueuePhaseTracker',
      caseCriteria(vectors, entry),
    )
    const tracker = new QueuePhaseTracker({ swaps: entry.input.swaps })
    const phases: QueuePhase[] = []
    const sent: QueuePhase[] = []

    for (const event of entry.input.events) {
      const step = tracker.apply(event)
      phases.push(step.phase)
      if (step.changed) sent.push(step.phase)
    }

    assert.deepEqual({ phases, sent }, entry.expect)
  })
}
