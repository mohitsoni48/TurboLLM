// The feature-local values of media-generation/workflows (common.md Values, `value:mgwf.*`) and the parent bounds a
// workflow's ranges may never leave (MGWF-C-046). The one place the workflow modules read them.
import { MGEN_LIMITS, makesVideo, type Mode, takesInputImage } from '../../domain/values'

export const MGWF_VALUES = {
  importMaxBytes: 5_242_880,
  importMaxNodes: 1000,
  importMaxPerMode: 20,
  /** SF-36: a file nested deeper than this is refused as holding no graph. */
  importMaxDepth: 64,
  nameMaxChars: 80,
  sizeMultiple: 16,
  imageSideRange: [256, 2048] as const,
  videoSideRange: [256, 1280] as const,
  videoLengthS: [1, 5] as const,
  videoLengthDefaultS: 3,
  defaultFps: 16,
  diskMargin: 1.1,
} as const

export type PresetName = 'square' | 'portrait' | 'landscape'

export interface Size {
  width: number
  height: number
}

const IMAGE_PRESETS: readonly (Size & { name: PresetName })[] = [
  { name: 'square', width: 1024, height: 1024 },
  { name: 'portrait', width: 832, height: 1216 },
  { name: 'landscape', width: 1216, height: 832 },
]

const VIDEO_PRESETS: readonly (Size & { name: PresetName })[] = [
  { name: 'square', width: 640, height: 640 },
  { name: 'portrait', width: 480, height: 832 },
  { name: 'landscape', width: 832, height: 480 },
]

export type WorkflowField = 'prompt' | 'negative_prompt' | 'input_image' | 'width' | 'height' | 'length' | 'seed' | 'steps'
export const WORKFLOW_FIELDS: readonly WorkflowField[] = ['prompt', 'negative_prompt', 'input_image', 'width', 'height', 'length', 'seed', 'steps']
export type RangedField = 'width' | 'height' | 'length' | 'seed' | 'steps'
export const RANGED_FIELDS: readonly RangedField[] = ['width', 'height', 'length', 'seed', 'steps']

export type Range = readonly [number, number]

/** `value:mgwf.preset.image` or `value:mgwf.preset.video` in their written order. */
export function standardPresets(mode: Mode): readonly (Size & { name: PresetName })[] {
  return makesVideo(mode) ? VIDEO_PRESETS : IMAGE_PRESETS
}

export function defaultPresetName(mode: Mode): PresetName {
  return makesVideo(mode) ? 'landscape' : 'square'
}

export function sideRange(mode: Mode): Range {
  return makesVideo(mode) ? MGWF_VALUES.videoSideRange : MGWF_VALUES.imageSideRange
}

/** The widest range a workflow may set for a numeric field: the parent's bounds or the mode's side range. */
export function parentBounds(field: RangedField, mode: Mode): Range {
  if (field === 'width' || field === 'height') return sideRange(mode)
  if (field === 'steps') return [MGEN_LIMITS.stepsMin, MGEN_LIMITS.stepsMax]
  if (field === 'seed') return [MGEN_LIMITS.seedMin, MGEN_LIMITS.seedMax]
  return [MGEN_LIMITS.videoLengthMinS, MGEN_LIMITS.videoLengthMaxS]
}

export function isImageMode(mode: Mode): boolean {
  return takesInputImage(mode)
}
