// The size a job resolves to against its workflow (MGWF-C-062, MGWF-C-106). A requested side outside the range is
// refused. The default size is the default preset, or in an image mode the input image's size scaled by one factor
// (up when a side is below the minimum, else down when a side is above the maximum). One given side takes the other
// from the default size's aspect. Every side is then rounded half up and clamped to a multiple inside the range.
import type { Mode } from '../../domain/values'
import { fitSide } from './sides'
import { isImageMode, type Size } from './values'

export const OUT_OF_WORKFLOW_RANGE = 'mgwf.rule.out_of_workflow_range' as const

export interface SideRange {
  min: number
  max: number
}

export interface SizeRequest {
  mode: Mode
  workflow: string
  width: SideRange
  height: SideRange
  multiple: number
  defaultPreset: Size
  request: Partial<Size>
  inputImage: Size | null
}

export interface SideRefusal {
  field: 'width' | 'height'
  rule: typeof OUT_OF_WORKFLOW_RANGE
  min: number
  max: number
  workflow: string
}

export function resolveSize(request: SizeRequest): Size | { refused: SideRefusal[] } {
  const refused = (['width', 'height'] as const)
    .filter((side) => {
      const value = request.request[side]
      return value !== undefined && (value < request[side].min || value > request[side].max)
    })
    .map((side) => ({ field: side, rule: OUT_OF_WORKFLOW_RANGE, min: request[side].min, max: request[side].max, workflow: request.workflow }))
  if (refused.length > 0) return { refused }
  const wanted = wantedSize(request.request, defaultSize(request))
  return {
    width: fitSide(wanted.width, [request.width.min, request.width.max], request.multiple),
    height: fitSide(wanted.height, [request.height.min, request.height.max], request.multiple),
  }
}

function defaultSize(request: SizeRequest): Size {
  if (isImageMode(request.mode) && request.inputImage) return scaledIntoRange(request.inputImage, request)
  return request.defaultPreset
}

function scaledIntoRange({ width, height }: Size, request: SizeRequest): Size {
  const up = Math.max(request.width.min / width, request.height.min / height)
  const down = Math.min(1, request.width.max / width, request.height.max / height)
  const factor = up > 1 ? up : down
  return { width: width * factor, height: height * factor }
}

function wantedSize(requested: Partial<Size>, fallback: Size): Size {
  const { width, height } = requested
  if (width !== undefined && height !== undefined) return { width, height }
  if (width !== undefined) return { width, height: (width * fallback.height) / fallback.width }
  if (height !== undefined) return { width: (height * fallback.width) / fallback.height, height }
  return fallback
}
