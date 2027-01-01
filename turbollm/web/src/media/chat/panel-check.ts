// What the generation panel shows and whether Generate sends (MGCH-C-013, MGCH-C-014, MGCH-C-015): the fields shown
// for the mode and the Advanced disclosure, the advanced fields the selected workflow does not use, each value's range
// error, and Generate's state. Field names are the send's field names. Pure: GenerationPanel calls it on each change.

export type PanelField = 'prompt' | 'size' | 'input_image' | 'length_s' | 'seed' | 'steps' | 'negative_prompt' | 'workflow'

export interface PanelFields {
  prompt?: string
  seed?: number | null
  steps?: number | null
  length_s?: number | null
}

export interface PanelWorkflow {
  /** The advanced fields the selected workflow maps onto its graph. */
  maps: readonly string[]
  /** The video length range, in seconds, the workflow allows. */
  lengthRange: readonly [number, number]
  /** The steps range, when the workflow narrows the parent's. */
  stepsRange?: readonly [number, number]
}

export interface PanelInput {
  mode: 'image' | 'video'
  advancedExpanded: boolean
  fields: PanelFields
  workflow: PanelWorkflow
}

export interface PanelView {
  visible: PanelField[]
  unused: PanelField[]
  unusedText: string
  errors: Partial<Record<PanelField, string>>
  generateEnabled: boolean
  sends: boolean
}

/** The parent's ranges (value:mgen.steps.range, value:mgen.seed.range). */
export const STEPS_RANGE: readonly [number, number] = [1, 150]
export const SEED_RANGE: readonly [number, number] = [0, 4_294_967_295]

const BASE_FIELDS: readonly PanelField[] = ['prompt', 'size', 'input_image']
const MAPPABLE_FIELDS: readonly PanelField[] = ['seed', 'steps', 'negative_prompt']
const ADVANCED_FIELDS: readonly PanelField[] = [...MAPPABLE_FIELDS, 'workflow']
const INVALID = 'mgen.error.field_invalid'

function outside(value: number | null | undefined, [min, max]: readonly [number, number]): boolean {
  return typeof value === 'number' && (!Number.isInteger(value) || value < min || value > max)
}

export function panelCheck({ mode, advancedExpanded, fields, workflow }: PanelInput): PanelView {
  const visible = [...BASE_FIELDS, ...(mode === 'video' ? ['length_s' as const] : []), ...(advancedExpanded ? ADVANCED_FIELDS : [])]
  const unused = advancedExpanded ? MAPPABLE_FIELDS.filter((field) => !workflow.maps.includes(field)) : []
  const errors: PanelView['errors'] = {}
  if (outside(fields.steps, workflow.stepsRange ?? STEPS_RANGE)) errors.steps = INVALID
  if (outside(fields.seed, SEED_RANGE)) errors.seed = INVALID
  if (mode === 'video' && outside(fields.length_s, workflow.lengthRange)) errors.length_s = INVALID
  const generateEnabled = (fields.prompt ?? '').trim() !== ''
  return {
    visible,
    unused,
    unusedText: 'mgch.panel.field_unused',
    errors,
    generateEnabled,
    sends: generateEnabled && Object.keys(errors).length === 0,
  }
}
