// Rounding and clamping of a pixel side to a workflow's multiple (MGWF-C-106): rounding is half up; clamping follows
// rounding, to the largest multiple not above the maximum or the smallest not below the minimum.
import type { Range } from './values'

export function roundHalfUp(side: number, multiple: number): number {
  return Math.floor(side / multiple + 0.5) * multiple
}

/** The smallest and largest multiples inside a range. */
export function multiplesInside([low, high]: Range, multiple: number): [number, number] {
  const lowest = Math.ceil(low / multiple) * multiple
  const highest = Math.floor(high / multiple) * multiple
  if (lowest > highest) throw new Error(`the range ${low} to ${high} holds no multiple of ${multiple}`)
  return [lowest, highest]
}

/** Rounds a side half up to the multiple, then clamps it to the nearest multiple inside the range. */
export function fitSide(side: number, range: Range, multiple: number): number {
  const [lowest, highest] = multiplesInside(range, multiple)
  return Math.min(Math.max(roundHalfUp(side, multiple), lowest), highest)
}
