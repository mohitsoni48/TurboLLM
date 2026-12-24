// mgwf_presets over domain/presets.ts: a default image workflow's presets from its native size (MGWF-C-066), a default
// video workflow's standard presets, an imported workflow's presets scaled to fit its range and rounded to its
// multiple, and the default preset from the file's size.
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
  /** The native size the manifest entry states (null for an imported workflow). */
  native: Size | null
}

type WorkflowPresets = (request: PresetsRequest) => { presets: (Size & { name: string })[]; default: string }

interface VectorRequest {
  kind: 'default' | 'imported'
  mode: Mode
  width: [number, number]
  height: [number, number]
  multiple: number
  file_size: [number, number] | null
  native: [number, number] | null
}

interface VectorResult {
  presets: { name: string; size: [number, number] }[]
  default: string
}

const vectors = loadMgwfVectors<VectorRequest, VectorResult>('mgwf_presets')

function sizeOf(pair: [number, number] | null): Size | null {
  return pair === null ? null : { width: pair[0], height: pair[1] }
}

function requestOf(input: VectorRequest): PresetsRequest {
  const { kind, mode, width, height, multiple } = input
  return { kind, mode, width, height, multiple, fileSize: sizeOf(input.file_size), native: sizeOf(input.native) }
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const workflowPresets = await seamFunction<WorkflowPresets>('media/workflows/domain/presets.ts', 'workflowPresets', mgwfCaseCriteria(vectors, entry))
    const offered = workflowPresets(requestOf(entry.input))
    const presets = offered.presets.map(({ name, width, height }) => ({ name, size: [width, height] }))
    assert.deepEqual({ presets, default: offered.default }, entry.expect)
  })
}
