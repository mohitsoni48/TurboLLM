// An imported workflow's range, default and frame settings for one field (MGWF-C-046, MGWF-C-105). Entered values
// outside the parent's bounds or the mode's side range are refused naming those bounds; unset ranges take them; an
// unset default is the file's value at the field's first target, except length, whose file value is a frame count:
// its default is that count over the frames per second, clamped into the length range.
import type { Mode } from '../../domain/values'
import { MGWF_VALUES, parentBounds, type RangedField } from './values'

export interface FrameRule {
  multiple: number
  offset: number
}

export interface EnteredRange {
  min?: number
  max?: number
  default?: number
}

export type FieldRangeResult =
  | { range: [number, number]; default: number }
  | { refused: 'mgwf.range.error.wider'; params: { field: RangedField; min: number; max: number } }

export const ANY_FRAME_COUNT: FrameRule = { multiple: 1, offset: 0 }

export function fieldRange(request: { mode: Mode; field: RangedField; entered: EnteredRange; fileValue: number; fps?: number }): FieldRangeResult {
  const [low, high] = parentBounds(request.field, request.mode)
  const { entered } = request
  const outside = [entered.min, entered.max, entered.default].some((value) => value !== undefined && (value < low || value > high))
  if (outside) return { refused: 'mgwf.range.error.wider', params: { field: request.field, min: low, max: high } }
  const range: [number, number] = [entered.min ?? low, entered.max ?? high]
  return { range, default: entered.default ?? fileDefault(request, range) }
}

function fileDefault(request: { field: RangedField; fileValue: number; fps?: number }, [low, high]: [number, number]): number {
  if (request.field !== 'length') return request.fileValue
  const seconds = request.fileValue / (request.fps ?? MGWF_VALUES.defaultFps)
  return Math.min(Math.max(seconds, low), high)
}

export function frameSettings(entered: { fps?: number; frameRule?: FrameRule }): { fps: number; frameRule: FrameRule } {
  return { fps: entered.fps ?? MGWF_VALUES.defaultFps, frameRule: entered.frameRule ?? { ...ANY_FRAME_COUNT } }
}
