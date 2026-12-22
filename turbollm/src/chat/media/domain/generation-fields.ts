// The generation fields a forced send or a generate call gives, as a parent submission's fields (MGCH-C-020.3,
// MGCH-C-101): `size` is `<width>x<height>` (SF-23; the workflow preset names come with media-generation/workflows,
// SF-20), `workflow` is the workflow ID, and every other field keeps its name. Absent and null fields are left out, so
// a field the user left empty stays unrequested (an empty seed is drawn by the parent).

export interface FieldsOutcome {
  fields: Record<string, unknown>
  failures: { field: string; rule: string }[]
}

const PASSED = ['negative_prompt', 'seed', 'steps', 'length_s', 'width', 'height'] as const
const SIZE = /^\s*(\d+)\s*[xX×]\s*(\d+)\s*$/

const SIZE_RULE = 'must be <width>x<height>'

/** The submission fields of `given` (a send body or a tool call's arguments). */
export function generationFields(given: Record<string, unknown>): FieldsOutcome {
  const fields: Record<string, unknown> = {}
  for (const name of PASSED) if (given[name] !== undefined && given[name] !== null) fields[name] = given[name]
  const workflow = given.workflow ?? given.workflow_id
  if (typeof workflow === 'string' && workflow !== '') fields.workflow_id = workflow
  const size = sizeOf(given.size)
  if (size === 'invalid') return { fields, failures: [{ field: 'size', rule: SIZE_RULE }] }
  if (size) Object.assign(fields, size)
  return { fields, failures: [] }
}

function sizeOf(value: unknown): { width: number; height: number } | null | 'invalid' {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'object') {
    const { width, height } = value as { width?: unknown; height?: unknown }
    return typeof width === 'number' && typeof height === 'number' ? { width, height } : 'invalid'
  }
  const match = typeof value === 'string' ? SIZE.exec(value) : null
  return match ? { width: Number(match[1]), height: Number(match[2]) } : 'invalid'
}
