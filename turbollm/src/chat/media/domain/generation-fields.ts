// The generation fields a forced send or a generate call gives, as a parent submission's fields (MGCH-C-020.3,
// MGCH-C-101): `size` is `<width>x<height>` or a size preset name of the workflow the job runs (SF-23), `workflow` is
// the workflow ID, and every other field keeps its name. Absent and null fields are left out, so a field the user left
// empty stays unrequested (an empty seed is drawn by the parent).
import type { SizePreset } from '../../../contract/media-workflows'

export interface FieldsOutcome {
  fields: Record<string, unknown>
  failures: { field: string; rule: string }[]
}

const PASSED = ['negative_prompt', 'seed', 'steps', 'length_s', 'width', 'height'] as const
const SIZE = /^\s*(\d+)\s*[xX×]\s*(\d+)\s*$/

const SIZE_RULE = 'must be <width>x<height> or a size preset name of the workflow'

/** The submission fields of `given` (a send body or a tool call's arguments); `presets` are those of the workflow the
 *  job runs, empty when it has none or they could not be read. */
export function generationFields(given: Record<string, unknown>, presets: readonly SizePreset[]): FieldsOutcome {
  const fields: Record<string, unknown> = {}
  for (const name of PASSED) if (given[name] !== undefined && given[name] !== null) fields[name] = given[name]
  const workflow = requestedWorkflow(given)
  if (workflow) fields.workflow_id = workflow
  const size = sizeOf(given.size, presets)
  if (size === 'invalid') return { fields, failures: [{ field: 'size', rule: SIZE_RULE }] }
  if (size) Object.assign(fields, size)
  return { fields, failures: [] }
}

/** The workflow ID `given` names, or null for the mode's active workflow. */
export function requestedWorkflow(given: Record<string, unknown>): string | null {
  const workflow = given.workflow ?? given.workflow_id
  return typeof workflow === 'string' && workflow !== '' ? workflow : null
}

/** Whether `given.size` names a preset, so the workflow's presets are needed to read it. */
export function namesSizePreset(given: Record<string, unknown>): boolean {
  return typeof given.size === 'string' && given.size.trim() !== '' && !SIZE.test(given.size)
}

function sizeOf(value: unknown, presets: readonly SizePreset[]): { width: number; height: number } | null | 'invalid' {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'object') {
    const { width, height } = value as { width?: unknown; height?: unknown }
    return typeof width === 'number' && typeof height === 'number' ? { width, height } : 'invalid'
  }
  if (typeof value !== 'string') return 'invalid'
  const match = SIZE.exec(value)
  if (match) return { width: Number(match[1]), height: Number(match[2]) }
  const preset = presets.find((candidate) => candidate.name === value.trim())
  return preset ? { width: preset.width, height: preset.height } : 'invalid'
}
