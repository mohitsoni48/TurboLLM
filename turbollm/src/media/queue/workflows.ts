// The built-in default workflow of each mode (MGEN-C-013.4): its name and version, which recorded fields it takes,
// and the defaults it resolves the rest to. Custom workflows are media-generation/workflows' to add; until then a
// `workflow_id` naming any other workflow is recorded as ignored.
import { makesVideo, type Mode, takesInputImage } from '../domain/values'
import type { WorkflowRef } from '../backend/contract'

export const DEFAULT_WORKFLOW_ID = 'default'

export interface WorkflowDefinition extends WorkflowRef {
  mode: Mode
  /** Requested fields this workflow reads; any other field a submission sets is recorded as ignored. */
  fields: readonly string[]
  defaults: Record<string, number>
}

const IMAGE_SIZE = { width: 1024, height: 1024 }
const VIDEO_SIZE = { width: 832, height: 480 }
const DEFAULT_STEPS = 20
const DEFAULT_LENGTH_S = 4

export function defaultWorkflow(mode: Mode): WorkflowDefinition {
  const fields = ['prompt', 'negative_prompt', 'seed', 'steps', 'workflow_id']
  const defaults: Record<string, number> = { steps: DEFAULT_STEPS }
  if (makesVideo(mode)) {
    fields.push('length_s')
    defaults.length_s = DEFAULT_LENGTH_S
  }
  if (!takesInputImage(mode)) {
    fields.push('width', 'height')
    Object.assign(defaults, makesVideo(mode) ? VIDEO_SIZE : IMAGE_SIZE)
  }
  return { name: `turbollm-${mode.replaceAll('_', '-')}`, version: '1', mode, fields, defaults }
}

/** The requested fields the workflow does not read, in the order they were given. */
export function ignoredFields(workflow: WorkflowDefinition, requested: Record<string, unknown>): string[] {
  return Object.keys(requested).filter((field) => {
    if (requested[field] === undefined || requested[field] === null) return false
    if (field === 'workflow_id') return requested.workflow_id !== DEFAULT_WORKFLOW_ID
    return !workflow.fields.includes(field)
  })
}
