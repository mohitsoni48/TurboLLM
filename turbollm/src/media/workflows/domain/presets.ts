// The size presets a workflow offers and which is the default (MGWF-C-061, MGWF-C-105). Defaults use their mode's
// standard presets. An imported workflow scales each standard preset by one factor (the largest at most 1 that fits
// both sides inside their maxima), rounds and clamps each side to its multiple; its default is the preset equal to the
// file's size, else square.
import type { Mode } from '../../domain/values'
import { fitSide } from './sides'
import { defaultPresetName, type PresetName, type Range, type Size, standardPresets } from './values'

export interface PresetsRequest {
  kind: 'default' | 'imported'
  mode: Mode
  width: Range
  height: Range
  multiple: number
  fileSize: Size | null
}

export interface OfferedPresets {
  presets: (Size & { name: PresetName })[]
  default: PresetName
}

export function workflowPresets(request: PresetsRequest): OfferedPresets {
  const standard = standardPresets(request.mode)
  if (request.kind === 'default') return { presets: standard.map((preset) => ({ ...preset })), default: defaultPresetName(request.mode) }
  const presets = standard.map((preset) => ({ name: preset.name, ...fitted(preset, request) }))
  const fileSize = request.fileSize
  const matching = fileSize ? presets.find((preset) => preset.width === fileSize.width && preset.height === fileSize.height) : undefined
  return { presets, default: matching?.name ?? 'square' }
}

function fitted(size: Size, request: PresetsRequest): Size {
  const factor = Math.min(1, request.width[1] / size.width, request.height[1] / size.height)
  return {
    width: fitSide(size.width * factor, request.width, request.multiple),
    height: fitSide(size.height * factor, request.height, request.multiple),
  }
}
