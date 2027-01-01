// mgwf_version_in_effect over the planned domain/version-in-effect.ts: the shipped version takes effect when it reads
// ready or the kept copy does not; while the backend is not ready the last decision stands.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

interface VersionReadiness {
  version: number
  readiness: string
}

interface VersionInEffectRequest {
  backendReady: boolean
  shipped: VersionReadiness
  kept: VersionReadiness | null
  lastDecision: number | null
}

type VersionInEffect = (request: VersionInEffectRequest) => { inEffect: number; waiting: number | null; keptAfter: number }

interface VectorRequest {
  backend_ready: boolean
  new: VersionReadiness
  kept: VersionReadiness | null
  last_decision: number | null
}

const vectors = loadMgwfVectors<VectorRequest, { in_effect: number; waiting: number | null; kept_after: number }>('mgwf_version_in_effect')

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const versionInEffect = await seamFunction<VersionInEffect>('media/workflows/domain/version-in-effect.ts', 'versionInEffect', mgwfCaseCriteria(vectors, entry))
    const input = entry.input
    const decided = versionInEffect({ backendReady: input.backend_ready, shipped: input.new, kept: input.kept, lastDecision: input.last_decision })
    assert.deepEqual({ in_effect: decided.inEffect, waiting: decided.waiting, kept_after: decided.keptAfter }, entry.expect)
  })
}
