// mgwf_ranges over the planned domain/ranges.ts: an imported workflow's range and default per field inside the
// parent's bounds and the mode's side range, and its frame settings.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, type Mode, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

interface FrameRule {
  multiple: number
  offset: number
}

interface EnteredRange {
  min?: number
  max?: number
  default?: number
}

type RangedField = 'width' | 'height' | 'length' | 'seed' | 'steps'

type FieldRangeResult = { range: [number, number]; default: number } | { refused: string; params: { field: RangedField; min: number; max: number } }

type FieldRange = (request: { mode: Mode; field: RangedField; entered: EnteredRange; fileValue: number; fps?: number }) => FieldRangeResult
type FrameSettings = (entered: { fps?: number; frameRule?: FrameRule }) => { fps: number; frameRule: FrameRule }

type VectorRequest =
  | { mode: Mode; field: RangedField; set: EnteredRange; file_value: number; fps?: number }
  | { mode: Mode; field: 'frame_settings'; set: { fps?: number; frame_rule?: FrameRule } }

const vectors = loadMgwfVectors<VectorRequest, Record<string, unknown>>('mgwf_ranges')
const SEAM = 'media/workflows/domain/ranges.ts'

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const criteria = mgwfCaseCriteria(vectors, entry)
    const input = entry.input
    if (input.field === 'frame_settings') {
      const frameSettings = await seamFunction<FrameSettings>(SEAM, 'frameSettings', criteria)
      const { fps, frame_rule: rule } = input.set
      const { fps: settledFps, frameRule } = frameSettings({ ...(fps === undefined ? {} : { fps }), ...(rule === undefined ? {} : { frameRule: rule }) })
      assert.deepEqual({ fps: settledFps, frame_rule: frameRule }, entry.expect)
      return
    }
    const fieldRange = await seamFunction<FieldRange>(SEAM, 'fieldRange', criteria)
    const request = { mode: input.mode, field: input.field, entered: input.set, fileValue: input.file_value }
    assert.deepEqual(fieldRange(input.fps === undefined ? request : { ...request, fps: input.fps }), entry.expect)
  })
}
