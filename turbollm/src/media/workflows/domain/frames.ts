// A video job's length turned into the frame count written to the graph (MGWF-C-063, MGWF-C-106): the allowed count
// (offset, offset + multiple, ...) nearest to length times frames per second, the lower on a tie, moved to the nearest
// allowed count whose length is inside the range when it falls outside.
import type { FrameRule } from './ranges'
import { OUT_OF_WORKFLOW_RANGE } from './size'

export interface FramesRequest {
  workflow: string
  rangeS: readonly [number, number]
  defaultS: number
  fps: number
  frameRule: FrameRule
  requestS: number | null
}

export interface LengthRefusal {
  field: 'length'
  rule: typeof OUT_OF_WORKFLOW_RANGE
  min: number
  max: number
  workflow: string
}

export type ResolvedFrames = { frames: number; lengthS: number } | { refused: LengthRefusal[] }

export function resolveFrames(request: FramesRequest): ResolvedFrames {
  const [low, high] = request.rangeS
  const seconds = request.requestS ?? request.defaultS
  if (seconds < low || seconds > high) {
    return { refused: [{ field: 'length', rule: OUT_OF_WORKFLOW_RANGE, min: low, max: high, workflow: request.workflow }] }
  }
  const { fps, frameRule } = request
  const frames = clampedIntoRange(nearestAllowed(seconds * fps, frameRule), low * fps, high * fps, frameRule)
  return { frames, lengthS: frames / fps }
}

function nearestAllowed(wanted: number, { multiple, offset }: FrameRule): number {
  if (wanted <= offset) return offset
  const below = offset + Math.floor((wanted - offset) / multiple) * multiple
  const above = below + multiple
  return wanted - below <= above - wanted ? below : above
}

function clampedIntoRange(frames: number, fewest: number, most: number, { multiple, offset }: FrameRule): number {
  const lowest = fewest <= offset ? offset : offset + Math.ceil((fewest - offset) / multiple) * multiple
  const highest = offset + Math.floor((most - offset) / multiple) * multiple
  if (most < offset || lowest > highest) throw new Error(`no allowed frame count lies between ${fewest} and ${most}`)
  return Math.min(Math.max(frames, lowest), highest)
}
