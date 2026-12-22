// mgwf_frames over the planned domain/frames.ts: a video length checked against the workflow's range and turned into
// the nearest frame count its frame rule allows, moved back inside the range when rounding left it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

interface FrameRule {
  multiple: number
  offset: number
}

interface FramesRequest {
  workflow: string
  rangeS: [number, number]
  defaultS: number
  fps: number
  frameRule: FrameRule
  requestS: number | null
}

interface LengthRefusal {
  field: 'length'
  rule: string
  min: number
  max: number
  workflow: string
}

type ResolvedFrames = { frames: number; lengthS: number } | { refused: LengthRefusal[] }

type ResolveFrames = (request: FramesRequest) => ResolvedFrames

interface VectorRequest {
  workflow: string
  range_s: [number, number]
  default_s: number
  fps: number
  frame_rule: FrameRule
  request_s: number | null
}

type VectorResult = { frames: number; length_s: number } | { refused: LengthRefusal[] }

const vectors = loadMgwfVectors<VectorRequest, VectorResult>('mgwf_frames')

function requestOf(input: VectorRequest): FramesRequest {
  return {
    workflow: input.workflow,
    rangeS: input.range_s,
    defaultS: input.default_s,
    fps: input.fps,
    frameRule: input.frame_rule,
    requestS: input.request_s,
  }
}

function vectorResultOf(result: ResolvedFrames): VectorResult {
  return 'refused' in result ? result : { frames: result.frames, length_s: result.lengthS }
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const resolveFrames = await seamFunction<ResolveFrames>('media/workflows/domain/frames.ts', 'resolveFrames', mgwfCaseCriteria(vectors, entry))
    assert.deepEqual(vectorResultOf(resolveFrames(requestOf(entry.input))), entry.expect)
  })
}
