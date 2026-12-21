// mgen_model_wait over the planned domain/model-wait.ts: what a request held for the GPU reads while it waits.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

type QueuePhase = 'idle' | 'running' | 'reloading'

interface ModelWait {
  held: boolean
  reads: string | null
  count: number | null
  model: string | null
}

type ModelWaitState = (state: { phase: QueuePhase; gateNodeHolds: boolean; queued: number; model: string }) => ModelWait

const vectors = loadVectors<{ phase: QueuePhase; gate_node_holds: boolean; queued: number; model: string }, ModelWait>(
  'mgen_model_wait',
)

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const modelWaitState = await seamFunction<ModelWaitState>('media/domain/model-wait.ts', 'modelWaitState', caseCriteria(vectors, entry))
    const { phase, gate_node_holds, queued, model } = entry.input

    assert.deepEqual(modelWaitState({ phase, gateNodeHolds: gate_node_holds, queued, model }), entry.expect)
  })
}
