// The legacy workflow override of a test build (MediaBootOptions.workflows, MGEN-C-013.4): a workflow given at boot
// takes its mode's place with the parent's field list, defaults and built graph (comfyui-graph.ts). Real workflows,
// defaults and imported ones, are media-generation/workflows' (src/media/workflows/).
import { isMode, type Mode } from '../domain/values'
import type { WorkflowRef } from '../backend/contract'

export interface WorkflowDefinition extends WorkflowRef {
  mode: Mode
  /** Requested fields this workflow reads; any other field a submission sets is recorded as ignored. */
  fields: readonly string[]
  defaults: Record<string, number>
}

/** A workflow given at boot, its mode not yet checked. */
export type GivenWorkflow = Omit<WorkflowDefinition, 'mode'> & { mode: string }

/** The given workflows by mode. One naming no mode, or a second one for the same mode, is a wiring mistake and stops
 *  the boot. */
export function legacyWorkflows(given: readonly GivenWorkflow[] = []): ReadonlyMap<Mode, WorkflowDefinition> {
  const byMode = new Map<Mode, WorkflowDefinition>()
  for (const workflow of given) {
    if (!isMode(workflow.mode)) throw new Error(`workflow ${workflow.name} names no media generation mode: ${workflow.mode}`)
    if (byMode.has(workflow.mode)) throw new Error(`two workflows given for ${workflow.mode}`)
    byMode.set(workflow.mode, { ...workflow, mode: workflow.mode })
  }
  return byMode
}

/** The requested fields a legacy workflow does not read, in the order they were given. */
export function ignoredFields(workflow: WorkflowDefinition, requested: Record<string, unknown>): string[] {
  return Object.keys(requested).filter((field) => requested[field] !== undefined && requested[field] !== null && !workflow.fields.includes(field))
}

/** A legacy workflow's resolved parameters: its defaults for what was not asked, the input image's size, a seed. */
export function legacyResolved(
  workflow: WorkflowDefinition,
  requested: Record<string, unknown>,
  image: { width: number; height: number } | null,
  seed: number,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = { prompt: requested.prompt }
  if (workflow.fields.includes('negative_prompt')) resolved.negative_prompt = requested.negative_prompt ?? ''
  for (const [field, fallback] of Object.entries(workflow.defaults)) resolved[field] = typeof requested[field] === 'number' ? requested[field] : fallback
  if (image) Object.assign(resolved, { width: image.width, height: image.height })
  resolved.seed = typeof requested.seed === 'number' ? requested.seed : seed
  return resolved
}
