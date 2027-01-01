// The generation panel's values as typed, and the forced send they make (MGCH-C-013 to MGCH-C-017): the mode and the
// input image give the job's mode, an empty seed is random, an empty steps or length takes the workflow's default,
// and the size is the chosen preset's name (SF-23).
import type { ForcedSendBody } from '../../lib/mgch-api'
import type { GenerationMode } from './generation-types'
import type { PanelFields } from './panel-check'
import type { PanelInputImage } from './panel-context'
import type { PanelWorkflowView } from './panel-workflows'

export interface PanelValues {
  mode: 'image' | 'video'
  prompt: string
  size: string | null
  length: string
  input: PanelInputImage | null
  seed: string
  steps: string
  negativePrompt: string
  workflow: string | null
}

/** The job's mode for the panel's mode and input image. */
export function panelGenerationMode(values: Pick<PanelValues, 'mode' | 'input'>): GenerationMode {
  if (values.mode === 'video') return values.input ? 'image_to_video' : 'text_to_video'
  return values.input ? 'image_to_image' : 'text_to_image'
}

/** A whole number typed in a field; null when the field is empty, NaN when it holds anything else. */
function typedNumber(text: string): number | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  return /^-?\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN
}

/** The panel's values as panel-check.ts reads them. */
export function checkedFields(values: PanelValues): PanelFields {
  return { prompt: values.prompt, seed: typedNumber(values.seed), steps: typedNumber(values.steps), length_s: values.mode === 'video' ? typedNumber(values.length) : null }
}

/** The send the panel's Generate makes, without its request key. */
export function panelSendBody(values: PanelValues, view: PanelWorkflowView): Omit<ForcedSendBody, 'requestKey'> {
  const fields = checkedFields(values)
  const body: Omit<ForcedSendBody, 'requestKey'> = { content: values.prompt.trim(), output: values.mode }
  if (values.input?.kind === 'media') body.input_image = `media:${values.input.mediaId}`
  if (values.input?.kind === 'file') body.images = [values.input.dataUrl]
  const defaultPreset = view.presets.find((preset) => preset.default)?.name
  if (values.size && values.size !== defaultPreset) body.size = values.size
  if (values.mode === 'video' && typeof fields.length_s === 'number') body.length_s = fields.length_s
  if (typeof fields.seed === 'number') body.seed = fields.seed
  if (typeof fields.steps === 'number') body.steps = fields.steps
  if (values.negativePrompt.trim() && view.maps.includes('negative_prompt')) body.negative_prompt = values.negativePrompt.trim()
  if (view.selected && view.selected.id !== view.active) body.workflow = view.selected.id
  return body
}
