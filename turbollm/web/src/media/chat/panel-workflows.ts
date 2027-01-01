// What the generation panel takes from each mode's workflows (MGCH-C-013, MGCH-C-014, MGCH-C-107; owner clarification
// SF-20): the workflow list with the selected one, its size presets, length and steps ranges, length default and the
// advanced fields it maps, all from media-generation/workflows' capabilities read (MGWF-C-060).
import type { FieldCapability, SizePreset, WorkflowCapabilities, WorkflowCapability } from '@contract/media-workflows'
import type { GenerationMode } from './generation-types'
import { STEPS_RANGE } from './panel-check'

/** What the panel needs of one mode: its workflows with the selected one, and that workflow's presets and ranges. */
export interface PanelWorkflowView {
  /** The workflow a send naming none uses; null until the capabilities read has answered. */
  active: string | null
  workflows: WorkflowCapability[]
  selected: WorkflowCapability | undefined
  presets: SizePreset[]
  /** Advanced fields the selected workflow maps (panel-check.ts's `maps`). */
  maps: string[]
  lengthRange: [number, number]
  lengthDefault: number | undefined
  stepsRange: [number, number]
}

const MAPPABLE_FIELDS = ['seed', 'steps', 'negative_prompt'] as const

/** The parent's length bounds (value:mgen.video.length_s), for a workflow that names none. */
const PARENT_LENGTH: readonly [number, number] = [1, 30]

/** Before the capabilities read answers (SF-48): no workflows or presets, no field marked unused, the parent's ranges. */
const UNREAD_VIEW: PanelWorkflowView = {
  active: null,
  workflows: [],
  selected: undefined,
  presets: [],
  maps: [...MAPPABLE_FIELDS],
  lengthRange: [PARENT_LENGTH[0], PARENT_LENGTH[1]],
  lengthDefault: undefined,
  stepsRange: [STEPS_RANGE[0], STEPS_RANGE[1]],
}

export function panelWorkflowView(capabilities: WorkflowCapabilities | undefined, mode: GenerationMode, chosen: string | null): PanelWorkflowView {
  if (!capabilities) return UNREAD_VIEW
  const { active, workflows } = capabilities.modes[mode]
  const selected = workflows.find((workflow) => workflow.id === chosen) ?? workflows.find((workflow) => workflow.id === active) ?? workflows[0]
  const fields = selected?.fields
  const length = fields?.length
  return {
    active,
    workflows,
    selected,
    presets: selected?.presets ?? [],
    maps: MAPPABLE_FIELDS.filter((field) => fields?.[field].supported),
    lengthRange: range(length, PARENT_LENGTH),
    lengthDefault: length?.supported && typeof length.default === 'number' ? length.default : undefined,
    stepsRange: range(fields?.steps, STEPS_RANGE),
  }
}

function range(field: FieldCapability | undefined, fallback: readonly [number, number]): [number, number] {
  return field?.supported ? [field.min ?? fallback[0], field.max ?? fallback[1]] : [fallback[0], fallback[1]]
}
