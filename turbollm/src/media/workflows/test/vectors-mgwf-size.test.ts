// mgwf_size over the planned domain/size.ts: a requested side checked against the workflow's range, the default size
// from the default preset or the fitted input image, one side's aspect from the default, rounding and clamping.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, type Mode, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

interface Size {
  width: number
  height: number
}

interface SideRange {
  min: number
  max: number
}

interface SizeRequest {
  mode: Mode
  workflow: string
  width: SideRange
  height: SideRange
  multiple: number
  defaultPreset: Size
  request: Partial<Size>
  inputImage: Size | null
}

interface SideRefusal {
  field: 'width' | 'height'
  rule: string
  min: number
  max: number
  workflow: string
}

type ResolveSize = (request: SizeRequest) => Size | { refused: SideRefusal[] }

type Pair = [number, number]

interface VectorRequest {
  mode: Mode
  workflow: string
  width: Pair
  height: Pair
  multiple: number
  default_preset: Pair
  request: Partial<Size>
  input_image: Pair | null
}

const vectors = loadMgwfVectors<VectorRequest, { size: Pair } | { refused: SideRefusal[] }>('mgwf_size')

function requestOf(input: VectorRequest): SizeRequest {
  const sizeOf = ([width, height]: Pair): Size => ({ width, height })
  return {
    mode: input.mode,
    workflow: input.workflow,
    width: { min: input.width[0], max: input.width[1] },
    height: { min: input.height[0], max: input.height[1] },
    multiple: input.multiple,
    defaultPreset: sizeOf(input.default_preset),
    request: input.request,
    inputImage: input.input_image === null ? null : sizeOf(input.input_image),
  }
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const resolveSize = await seamFunction<ResolveSize>('media/workflows/domain/size.ts', 'resolveSize', mgwfCaseCriteria(vectors, entry))
    const resolved = resolveSize(requestOf(entry.input))
    assert.deepEqual('refused' in resolved ? resolved : { size: [resolved.width, resolved.height] }, entry.expect)
  })
}
