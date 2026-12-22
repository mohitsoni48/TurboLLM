// The built-in default workflow of each mode (MGEN-C-013.4): its name and version, which recorded fields it takes,
// and the defaults it resolves the rest to. Custom workflows are media-generation/workflows' to add; until then a
// `workflow_id` naming any other workflow is recorded as ignored. A test build may put a workflow of its own in place
// of a mode's default (MediaBootOptions.workflows), as a flow's precondition asks.
import { isMode, makesVideo, type Mode, takesInputImage } from '../domain/values'
import type { WorkflowRef } from '../backend/contract'

export const DEFAULT_WORKFLOW_ID = 'default'

export interface WorkflowDefinition extends WorkflowRef {
  mode: Mode
  /** Requested fields this workflow reads; any other field a submission sets is recorded as ignored. */
  fields: readonly string[]
  defaults: Record<string, number>
}

/** The workflow a job of each mode runs. */
export type WorkflowCatalogue = (mode: Mode) => WorkflowDefinition

/** A workflow given at boot, its mode not yet checked. */
export type GivenWorkflow = Omit<WorkflowDefinition, 'mode'> & { mode: string }

/** Each mode's default workflow, or the given workflow of that mode in its place. A given workflow naming no mode, or a
 *  second one for the same mode, is a wiring mistake and stops the boot. */
export function workflowCatalogue(given: readonly GivenWorkflow[] = []): WorkflowCatalogue {
  const byMode = new Map<Mode, WorkflowDefinition>()
  for (const workflow of given) {
    if (!isMode(workflow.mode)) throw new Error(`workflow ${workflow.name} names no media generation mode: ${workflow.mode}`)
    if (byMode.has(workflow.mode)) throw new Error(`two workflows given for ${workflow.mode}`)
    byMode.set(workflow.mode, { ...workflow, mode: workflow.mode })
  }
  return (mode) => byMode.get(mode) ?? defaultWorkflow(mode)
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
