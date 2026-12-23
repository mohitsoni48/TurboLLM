// The port the parent's intake calls (MGWF-C-106): a checked submission resolved against the named or active
// workflow, its readiness (MGWF-C-012), ranges, size, length, seed and steps, with the graph copy fixed on the job.
// A test build's legacy override (MediaBootOptions.workflows) keeps the parent's resolution for its mode, and fixes the
// built-in graph on the job, so a local backend never builds one itself (CHEF-C-071.3).
import { promptGraph } from '../backend/comfyui/comfyui-graph'
import type { FieldFailure } from '../domain/submission'
import { type Mode, takesInputImage } from '../domain/values'
import { fillString } from '../strings'
import type { ImageFacts, WorkflowIntake, WorkflowResolver } from '../queue/submission-intake'
import { ignoredFields, legacyResolved, type WorkflowDefinition } from '../queue/workflows'
import { drawSeed } from '../queue/submission-intake'
import { type Refusal, type ResolvableWorkflow, type Resolved, resolveSubmission, type Submission } from './domain/resolve'
import type { WorkflowCatalog, WorkflowNow } from './workflow-catalog'

const FIELD_NAMES: Record<string, string> = { length: 'length_s' }

export class CatalogResolver implements WorkflowResolver {
  constructor(
    private readonly catalog: WorkflowCatalog,
    private readonly legacy: ReadonlyMap<Mode, WorkflowDefinition>,
    private readonly random: () => number,
  ) {}

  async resolve(mode: Mode, requested: Record<string, unknown>, image: ImageFacts | null): Promise<WorkflowIntake> {
    const legacy = this.legacy.get(mode)
    if (legacy && requested.workflow_id === undefined) return legacyIntake(mode, legacy, requested, image, drawSeed(this.random))
    if (await this.catalog.listing.follow()) this.catalog.publish('readiness')
    const resolution = resolveSubmission({
      workflows: this.resolvable(mode),
      active: { [mode]: this.catalog.activeId(mode) },
      request: submissionOf(mode, requested, image),
      randomSeed: (range) => drawSeed(this.random, range),
    })
    if ('refused' in resolution) return { ok: false, fields: resolution.refused.map(fieldFailure) }
    return this.accepted(mode, resolution, requested, image)
  }

  private resolvable(mode: Mode): ResolvableWorkflow[] {
    return [this.catalog.defaultNow(mode), ...this.catalog.importedOf(mode)].map(resolvableOf)
  }

  private accepted(mode: Mode, resolution: Resolved, requested: Record<string, unknown>, image: ImageFacts | null): WorkflowIntake {
    const chosen = this.resolvable(mode).find((workflow) => workflow.id === resolution.workflow)
    const record = chosen ?? null
    const resolved: Record<string, unknown> = { prompt: requested.prompt }
    if (record && (record.mapping.negative_prompt ?? []).length > 0) resolved.negative_prompt = requested.negative_prompt ?? ''
    const size = resolution.size ?? (image ? { width: image.width, height: image.height } : null)
    if (size) Object.assign(resolved, size)
    if (resolution.lengthS !== undefined) resolved.length_s = resolution.lengthS
    if (resolution.seed !== null) resolved.seed = resolution.seed
    if (resolution.steps !== null) resolved.steps = resolution.steps
    return {
      ok: true,
      workflow: {
        id: resolution.workflow,
        name: record?.name ?? resolution.workflow,
        version: String(resolution.version),
        graph: resolution.graph,
        inputImageTargets: record?.mapping.input_image ?? [],
      },
      resolved,
      ignored: resolution.ignored.map((field) => FIELD_NAMES[field] ?? field),
    }
  }
}

/** On a forwarding device the media host resolves: the request goes on as asked (MGEN-C-005). */
export const PASS_THROUGH_RESOLVER: WorkflowResolver = {
  resolve: async (_mode, requested) => ({ ok: true, workflow: { name: 'forwarded', version: '0' }, resolved: { ...requested }, ignored: [] }),
}

/** The built-in graph's input image node and input, filled with the uploaded image's name at hand-over. */
const LEGACY_INPUT_TARGET: [string, string] = ['10', 'image']

function legacyIntake(mode: Mode, workflow: WorkflowDefinition, requested: Record<string, unknown>, image: ImageFacts | null, seed: number): WorkflowIntake {
  const resolved = legacyResolved(workflow, requested, image, seed)
  const withInput = takesInputImage(mode) && image !== null
  const graph = promptGraph(mode, resolved, withInput ? '' : null)
  const fixed = { name: workflow.name, version: workflow.version, graph, inputImageTargets: withInput ? [LEGACY_INPUT_TARGET] : [] }
  return { ok: true, workflow: fixed, resolved, ignored: ignoredFields(workflow, requested) }
}

function resolvableOf(now: WorkflowNow): ResolvableWorkflow {
  const { record } = now
  const fields: ResolvableWorkflow['fields'] = {}
  for (const [field, range] of Object.entries(record.ranges)) {
    fields[field as keyof typeof fields] = { min: range.min, max: range.max, ...(range.default === null ? {} : { default: range.default }) }
  }
  return {
    id: record.id,
    mode: record.mode,
    kind: record.kind,
    name: record.name,
    version: record.version,
    readiness: now.readiness.state,
    graph: record.graph,
    mapping: record.mapping,
    fields,
    ...(record.presets ? { presets: record.presets } : {}),
    multiple: record.multiple,
    frames: record.frames,
  }
}

function submissionOf(mode: Mode, requested: Record<string, unknown>, image: ImageFacts | null): Submission {
  const number = (key: string) => (typeof requested[key] === 'number' ? { [key]: requested[key] as number } : {})
  return {
    mode,
    prompt: String(requested.prompt ?? ''),
    ...(typeof requested.workflow_id === 'string' ? { workflow: requested.workflow_id } : {}),
    ...(typeof requested.negative_prompt === 'string' ? { negativePrompt: requested.negative_prompt } : {}),
    ...(image ? { inputImageSize: { width: image.width, height: image.height } } : {}),
    ...number('seed'),
    ...number('steps'),
    ...number('width'),
    ...number('height'),
    ...(typeof requested.length_s === 'number' ? { lengthS: requested.length_s } : {}),
  }
}

function fieldFailure(refusal: Refusal): FieldFailure {
  return { field: refusal.field, rule: fillString(refusal.rule, refusal.params), code: refusal.rule, params: refusal.params }
}
