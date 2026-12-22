// Where the generation panel takes each mode's workflows, size presets, ranges and defaults from (MGCH-C-013,
// MGCH-C-014; owner clarification SF-20): media-generation/workflows' capabilities read (MGWF-C-060), whose contract
// (`@contract/media-workflows`) and hook (`useWorkflowCapabilities()` in web/src/lib/mgwf-queries.ts) are built on
// that feature's branch. Until it merges, the panel reads the built-in default workflow of each mode in the same
// shape, from the workflows spec's Values (value:mgwf.preset.image, value:mgwf.preset.video,
// value:mgwf.default.video_length_s) and the parent's ranges. Merging it replaces `useWorkflowCapabilitiesSeam` with
// that hook and these types with the contract's; nothing else in the panel changes.
import type { GenerationMode } from './generation-types'
import { SEED_RANGE, STEPS_RANGE } from './panel-check'

// The shape of workflows plan section 5 (`@contract/media-workflows`), the parts the panel reads.
export type WorkflowField = 'prompt' | 'negative_prompt' | 'input_image' | 'width' | 'height' | 'length' | 'seed' | 'steps'
export type FieldCapability = { supported: false } | { supported: true; min?: number; max?: number; default?: number | null; multiple?: number }
export type SizePreset = { name: 'square' | 'portrait' | 'landscape'; width: number; height: number; default: boolean }

export interface WorkflowCapability {
  id: string
  kind: 'default' | 'imported'
  name: string
  version: number
  fields: Record<WorkflowField, FieldCapability>
  presets: SizePreset[] | null
}

export interface WorkflowCapabilities {
  host: string | null
  modes: Record<GenerationMode, { active: string; workflows: WorkflowCapability[] }>
}

const IMAGE_PRESETS: SizePreset[] = [
  { name: 'square', width: 1024, height: 1024, default: true },
  { name: 'portrait', width: 832, height: 1216, default: false },
  { name: 'landscape', width: 1216, height: 832, default: false },
]
const VIDEO_PRESETS: SizePreset[] = [
  { name: 'square', width: 640, height: 640, default: false },
  { name: 'portrait', width: 480, height: 832, default: false },
  { name: 'landscape', width: 832, height: 480, default: true },
]
const VIDEO_LENGTH = { min: 1, max: 5, default: 3 }

function builtInWorkflow(mode: GenerationMode): WorkflowCapability {
  const video = mode.endsWith('_video')
  const presets = video ? VIDEO_PRESETS : IMAGE_PRESETS
  const side = presets.find((preset) => preset.default) ?? presets[0]
  const sized = mode !== 'image_to_image'
  return {
    id: `default.${mode}`,
    kind: 'default',
    name: mode,
    version: 1,
    fields: {
      prompt: { supported: true },
      negative_prompt: { supported: true },
      input_image: mode.startsWith('image_') ? { supported: true } : { supported: false },
      width: sized ? { supported: true, default: side.width } : { supported: false },
      height: sized ? { supported: true, default: side.height } : { supported: false },
      length: video ? { supported: true, ...VIDEO_LENGTH } : { supported: false },
      seed: { supported: true, min: SEED_RANGE[0], max: SEED_RANGE[1], default: null },
      steps: { supported: true, min: STEPS_RANGE[0], max: STEPS_RANGE[1] },
    },
    presets: sized ? presets : null,
  }
}

const MODES: GenerationMode[] = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']

/** The built-in default workflow of every mode, as the capabilities read reports a default. */
export const BUILT_IN_CAPABILITIES: WorkflowCapabilities = {
  host: null,
  modes: Object.fromEntries(MODES.map((mode) => [mode, { active: `default.${mode}`, workflows: [builtInWorkflow(mode)] }])) as WorkflowCapabilities['modes'],
}

/** The panel's source of workflow capabilities (see the file comment). */
export function useWorkflowCapabilitiesSeam(): WorkflowCapabilities {
  return BUILT_IN_CAPABILITIES
}

/** What the panel needs of one mode: its workflows with the selected one, and that workflow's presets and ranges. */
export interface PanelWorkflowView {
  /** The workflow a send naming none uses. */
  active: string
  workflows: WorkflowCapability[]
  selected: WorkflowCapability | undefined
  presets: SizePreset[]
  /** Advanced fields the selected workflow maps (panel-check.ts's `maps`). */
  maps: string[]
  lengthRange: [number, number]
  lengthDefault: number | undefined
  stepsRange: [number, number]
}

function range(field: FieldCapability | undefined, fallback: readonly [number, number]): [number, number] {
  return field?.supported ? [field.min ?? fallback[0], field.max ?? fallback[1]] : [fallback[0], fallback[1]]
}

/** The parent's length bounds (value:mgen.video.length_s), for a workflow that names none. */
const PARENT_LENGTH: readonly [number, number] = [1, 30]

export function panelWorkflowView(capabilities: WorkflowCapabilities, mode: GenerationMode, chosen: string | null): PanelWorkflowView {
  const { active, workflows } = capabilities.modes[mode]
  const selected = workflows.find((workflow) => workflow.id === chosen) ?? workflows.find((workflow) => workflow.id === active) ?? workflows[0]
  const fields = selected?.fields
  const length = fields?.length
  return {
    active,
    workflows,
    selected,
    presets: selected?.presets ?? [],
    maps: (['seed', 'steps', 'negative_prompt'] as const).filter((field) => fields?.[field].supported),
    lengthRange: range(length, PARENT_LENGTH),
    lengthDefault: length?.supported && typeof length.default === 'number' ? length.default : undefined,
    stepsRange: range(fields?.steps, STEPS_RANGE),
  }
}
