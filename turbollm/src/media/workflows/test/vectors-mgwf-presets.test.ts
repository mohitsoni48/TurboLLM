// mgwf_presets over the planned domain/presets.ts: a default's standard presets, an imported workflow's presets scaled
// to fit its range and rounded to its multiple, and the default preset from the file's size.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, type Mode, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

interface Size {
  width: number
  height: number
}

interface PresetsRequest {
  kind: 'default' | 'imported'
  mode: Mode
  width: [number, number]
  height: [number, number]
  multiple: number
  fileSize: Size | null
}

type WorkflowPresets = (request: PresetsRequest) => { presets: (Size & { name: string })[]; default: string }

interface VectorRequest {
  kind: 'default' | 'imported'
  mode: Mode
  width: [number, number]
  height: [number, number]
  multiple: number
  file_size: [number, number] | null
}

interface VectorResult {
  presets: { name: string; size: [number, number] }[]
  default: string
}

const vectors = loadMgwfVectors<VectorRequest, VectorResult>('mgwf_presets')

function requestOf(input: VectorRequest): PresetsRequest {
  const fileSize = input.file_size === null ? null : { width: input.file_size[0], height: input.file_size[1] }
  return { kind: input.kind, mode: input.mode, width: input.width, height: input.height, multiple: input.multiple, fileSize }
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const workflowPresets = await seamFunction<WorkflowPresets>('media/workflows/domain/presets.ts', 'workflowPresets', mgwfCaseCriteria(vectors, entry))
    const offered = workflowPresets(requestOf(entry.input))
    const presets = offered.presets.map(({ name, width, height }) => ({ name, size: [width, height] }))
    assert.deepEqual({ presets, default: offered.default }, entry.expect)
  })
}
