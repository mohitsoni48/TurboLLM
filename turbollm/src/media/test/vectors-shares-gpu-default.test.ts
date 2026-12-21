// mgen_shares_gpu_default over the planned domain/shares-gpu-default.ts: on for an address on this machine, off for
// another machine, never for forwarding.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

type SharesGpuDefault = (setup: { backend: 'comfyui' | 'forward'; address: string; thisMachine: string[] }) => boolean

const vectors = loadVectors<{ backend: 'comfyui' | 'forward'; address: string; this_machine?: string[] }, { shares_gpu: boolean }>(
  'mgen_shares_gpu_default',
)

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const sharesGpuDefault = await seamFunction<SharesGpuDefault>(
      'media/domain/shares-gpu-default.ts',
      'sharesGpuDefault',
      caseCriteria(vectors, entry),
    )
    const { backend, address, this_machine } = entry.input

    assert.deepEqual({ shares_gpu: sharesGpuDefault({ backend, address, thisMachine: this_machine ?? [] }) }, entry.expect)
  })
}
