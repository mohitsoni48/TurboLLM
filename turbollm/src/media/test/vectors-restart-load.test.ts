// mgen_restart_load over the planned domain/restart-load.ts: a durable swap record wins over the startup setting, and
// at most one model loads at daemon start.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

interface ModelChoice {
  model: string
  options: string
}

type StartupLoads = (start: { swapRecord: ModelChoice | null; loadLastOnStart: boolean; lastModel: ModelChoice | null }) => ModelChoice[]

interface VectorStart {
  swap_record: ModelChoice | null
  load_last_on_start: boolean
  last_model: ModelChoice | null
}

const vectors = loadVectors<VectorStart, { loads: string[] }>('mgen_restart_load')

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const startupLoads = await seamFunction<StartupLoads>('media/domain/restart-load.ts', 'startupLoads', caseCriteria(vectors, entry))
    const { swap_record, load_last_on_start, last_model } = entry.input

    const loads = startupLoads({ swapRecord: swap_record, loadLastOnStart: load_last_on_start, lastModel: last_model })

    assert.deepEqual({ loads: loads.map((load) => `${load.model} ${load.options}`) }, entry.expect)
  })
}
