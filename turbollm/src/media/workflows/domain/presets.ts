// The size presets a workflow offers and which is the default (MGWF-C-061, MGWF-C-066, MGWF-C-105). A default that
// makes an image follows its model's native size: square is the native size and the default, portrait and landscape
// keep the native side as the short side and 1.5 times it, rounded half up to the multiple, as the long side. A default
// that makes video uses its mode's standard presets. An imported workflow scales each standard preset by one factor (the
// largest at most 1 that fits both sides inside their maxima), rounds and clamps each side to its multiple; its default
// is the preset equal to the file's size, else square.
import { makesVideo, type Mode } from '../../domain/values'
import { fitSide, roundHalfUp } from './sides'
import { defaultPresetName, type PresetName, type Range, type Size, standardPresets } from './values'

export interface PresetsRequest {
  kind: 'default' | 'imported'
  mode: Mode
  width: Range
  height: Range
  multiple: number
  fileSize: Size | null
  /** The native size a default's manifest entry states; null for an imported workflow. */
  native: Size | null
}

export interface OfferedPresets {
  presets: (Size & { name: PresetName })[]
  default: PresetName
}

const LONG_SIDE_PER_SHORT_SIDE = 1.5

export function workflowPresets(request: PresetsRequest): OfferedPresets {
  if (request.kind === 'default' && !makesVideo(request.mode)) return { presets: defaultImagePresets(request), default: 'square' }
  const standard = standardPresets(request.mode)
  if (request.kind === 'default') return { presets: standard.map((preset) => ({ ...preset })), default: defaultPresetName(request.mode) }
  const presets = standard.map((preset) => ({ name: preset.name, ...fitted(preset, request) }))
  const fileSize = request.fileSize
  const matching = fileSize ? presets.find((preset) => preset.width === fileSize.width && preset.height === fileSize.height) : undefined
  return { presets, default: matching?.name ?? 'square' }
}

export type NativePresets = { ok: true; presets: (Size & { name: PresetName })[] } | { ok: false; problem: string }

/** The presets of a default that makes an image, from its model's square native size (MGWF-C-066). */
export function nativePresets(native: Size, bounds: Pick<PresetsRequest, 'width' | 'height' | 'multiple'>): NativePresets {
  if (native.width !== native.height) return { ok: false, problem: `the native size ${native.width} x ${native.height} is not square` }
  const side = native.width
  const longSide = roundHalfUp(side * LONG_SIDE_PER_SHORT_SIDE, bounds.multiple)
  if (!isInside(longSide, bounds.width) || !isInside(longSide, bounds.height)) return { ok: false, problem: `the long preset side ${longSide} leaves the size range` }
  return {
    ok: true,
    presets: [
      { name: 'square', width: side, height: side },
      { name: 'portrait', width: side, height: longSide },
      { name: 'landscape', width: longSide, height: side },
    ],
  }
}

/** A default's native presets; a manifest that breaks the rule's premises is a packaging mistake and stops the boot. */
function defaultImagePresets(request: PresetsRequest): (Size & { name: PresetName })[] {
  if (!request.native) throw new Error(`the ${request.mode} default states no native size`)
  const offered = nativePresets(request.native, request)
  if (!offered.ok) throw new Error(`the ${request.mode} default: ${offered.problem}`)
  return offered.presets
}

function isInside(side: number, [low, high]: Range): boolean {
  return side >= low && side <= high
}

function fitted(size: Size, request: PresetsRequest): Size {
  const factor = Math.min(1, request.width[1] / size.width, request.height[1] / size.height)
  return {
    width: fitSide(size.width * factor, request.width, request.multiple),
    height: fitSide(size.height * factor, request.height, request.multiple),
  }
}
