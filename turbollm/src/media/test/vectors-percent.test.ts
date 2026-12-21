// mgen_percent over the planned domain/percent.ts: the percent sent never decreases and never passes 100.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

type ClampPercent = (lastSent: number, computed: number) => number

const vectors = loadVectors<{ computed: number[] }, { sent: number[] }>('mgen_percent')

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const clampPercent = await seamFunction<ClampPercent>('media/domain/percent.ts', 'clampPercent', caseCriteria(vectors, entry))
    const sent: number[] = []
    let lastSent = 0
    for (const computed of entry.input.computed) {
      lastSent = clampPercent(lastSent, computed)
      sent.push(lastSent)
    }

    assert.deepEqual({ sent }, entry.expect)
  })
}
