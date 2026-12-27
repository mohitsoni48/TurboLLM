// A submission resolved against its workflow (MGWF-C-106): the named or active workflow (a default's version in
// effect is given), readiness (MGWF-C-012), each supported field checked and fitted, unsupported requested fields
// ignored (MGWF-C-045), an empty seed drawn inside the workflow's range (MGWF-C-064), and a copy of the graph with
// every mapped target written and nothing else (MGWF-C-065). Size and length are resolved when the workflow states
// its presets and frame settings; an input image's ComfyUI name is written by the backend after the upload.
import type { Mode } from '../../domain/values'
import { copyGraph, type Graph, type Target } from './graph'
import { resolveFrames } from './frames'
import { type Mapping, withoutTargets } from './proposal'
import type { FrameRule } from './ranges'
import { OUT_OF_WORKFLOW_RANGE, resolveSize } from './size'
import { parentBounds, type RangedField, type Size, WORKFLOW_FIELDS, type WorkflowField } from './values'

export interface FieldSettings {
  min?: number
  max?: number
  default?: number
}

export interface ResolvableWorkflow {
  id: string
  mode: Mode
  kind: 'default' | 'imported'
  name: string
  version: number
  readiness: string
  graph: Graph
  mapping: Mapping
  fields: Partial<Record<WorkflowField, FieldSettings>>
  presets?: readonly (Size & { default: boolean })[]
  multiple?: number
  frames?: { fps: number; rule: FrameRule } | null
}

export interface Submission {
  mode: Mode
  workflow?: string
  prompt: string
  negativePrompt?: string
  inputImageName?: string
  inputImageSize?: Size
  seed?: number
  steps?: number
  width?: number
  height?: number
  lengthS?: number
}

export interface Refusal {
  field: string
  rule: string
  params: Record<string, string | number>
}

export interface GraphWrite {
  node: string
  input: string
  value: string | number
}

export interface Resolved {
  workflow: string
  version: number
  ignored: WorkflowField[]
  seed: number | null
  steps: number | null
  writes: GraphWrite[]
  graph: Graph
  size?: Size
  lengthS?: number
}

export type Resolution = Resolved | { refused: Refusal[] }

const NOT_RUNNABLE = new Set(['models_missing', 'nodes_missing', 'invalid'])

export interface ResolveRequest {
  workflows: readonly ResolvableWorkflow[]
  active: Partial<Record<Mode, string>>
  request: Submission
  /** Draws a seed inside the given range. */
  randomSeed: (range: [number, number]) => number
}

export function resolveSubmission({ workflows, active, request, randomSeed }: ResolveRequest): Resolution {
  const picked = pickWorkflow(workflows, active, request)
  const workflow = picked && withPromptKept(picked)
  if (!workflow) return refusal('workflow', 'mgwf.rule.workflow_unknown', { mode: request.mode })
  if (NOT_RUNNABLE.has(workflow.readiness)) return refusal('workflow', 'mgwf.rule.workflow_not_ready', { readiness: workflow.readiness })
  const size = sizeOf(workflow, request)
  const length = lengthOf(workflow, request)
  const problems = [...rangeProblems(workflow, request, 'seed'), ...rangeProblems(workflow, request, 'steps'), ...size.problems, ...length.problems]
  if (problems.length > 0) return { refused: problems }
  return resolved(workflow, request, randomSeed, { size: size.value, length: length.value })
}

/** The workflow with no negative prompt target that the prompt also writes, so it can never overwrite the prompt. */
function withPromptKept(workflow: ResolvableWorkflow): ResolvableWorkflow {
  const negative = workflow.mapping.negative_prompt
  if (!negative) return workflow
  return { ...workflow, mapping: { ...workflow.mapping, negative_prompt: withoutTargets(negative, workflow.mapping.prompt ?? []) } }
}

/** The named workflow of the request's mode, else the active one, else the mode's default; null for an unknown name. */
export function pickWorkflow(workflows: readonly ResolvableWorkflow[], active: Partial<Record<Mode, string>>, request: { mode: Mode; workflow?: string }): ResolvableWorkflow | null {
  const byId = new Map(workflows.map((workflow) => [workflow.id, workflow]))
  if (request.workflow !== undefined) {
    const named = byId.get(request.workflow)
    return named && named.mode === request.mode ? named : null
  }
  const chosen = byId.get(active[request.mode] ?? '')
  if (chosen && chosen.mode === request.mode) return chosen
  return workflows.find((workflow) => workflow.mode === request.mode && workflow.kind === 'default') ?? null
}

function isMapped(workflow: ResolvableWorkflow, field: WorkflowField): boolean {
  return (workflow.mapping[field] ?? []).length > 0
}

function rangeOf(workflow: ResolvableWorkflow, field: RangedField): [number, number] {
  const [low, high] = parentBounds(field, workflow.mode)
  const settings = workflow.fields[field]
  return [settings?.min ?? low, settings?.max ?? high]
}

function rangeProblems(workflow: ResolvableWorkflow, request: Submission, field: 'seed' | 'steps'): Refusal[] {
  const value = request[field]
  if (value === undefined || !isMapped(workflow, field)) return []
  const [low, high] = rangeOf(workflow, field)
  if (value >= low && value <= high) return []
  return [{ field, rule: OUT_OF_WORKFLOW_RANGE, params: { min: low, max: high, workflow: workflow.name } }]
}

type Fitted<T> = { value: T | undefined; problems: Refusal[] }

function sizeOf(workflow: ResolvableWorkflow, request: Submission): Fitted<Size> {
  const preset = workflow.presets?.find((p) => p.default)
  if (!preset || !isMapped(workflow, 'width') || !isMapped(workflow, 'height')) return { value: undefined, problems: [] }
  const [widthMin, widthMax] = rangeOf(workflow, 'width')
  const [heightMin, heightMax] = rangeOf(workflow, 'height')
  const requested: Partial<Size> = {}
  if (request.width !== undefined) requested.width = request.width
  if (request.height !== undefined) requested.height = request.height
  const result = resolveSize({
    mode: workflow.mode,
    workflow: workflow.name,
    width: { min: widthMin, max: widthMax },
    height: { min: heightMin, max: heightMax },
    multiple: workflow.multiple ?? 16,
    defaultPreset: { width: preset.width, height: preset.height },
    request: requested,
    inputImage: request.inputImageSize ?? null,
  })
  if ('refused' in result) return { value: undefined, problems: result.refused.map(({ field, rule, min, max, workflow: name }) => ({ field, rule, params: { min, max, workflow: name } })) }
  return { value: result, problems: [] }
}

function lengthOf(workflow: ResolvableWorkflow, request: Submission): Fitted<{ frames: number; lengthS: number }> {
  if (!workflow.frames || !isMapped(workflow, 'length')) return { value: undefined, problems: [] }
  const range = rangeOf(workflow, 'length')
  const result = resolveFrames({
    workflow: workflow.name,
    rangeS: range,
    defaultS: workflow.fields.length?.default ?? range[0],
    fps: workflow.frames.fps,
    frameRule: workflow.frames.rule,
    requestS: request.lengthS ?? null,
  })
  if ('refused' in result) return { value: undefined, problems: result.refused.map(({ field, rule, min, max, workflow: name }) => ({ field, rule, params: { min, max, workflow: name } })) }
  return { value: result, problems: [] }
}

function resolved(
  workflow: ResolvableWorkflow,
  request: Submission,
  randomSeed: (range: [number, number]) => number,
  fitted: { size: Size | undefined; length: { frames: number; lengthS: number } | undefined },
): Resolved {
  const values: Partial<Record<WorkflowField, string | number | undefined>> = {
    prompt: request.prompt,
    negative_prompt: request.negativePrompt ?? '',
    input_image: request.inputImageName,
    seed: request.seed ?? drawnSeed(rangeOf(workflow, 'seed'), randomSeed),
    steps: request.steps ?? workflow.fields.steps?.default,
    width: fitted.size?.width,
    height: fitted.size?.height,
    length: fitted.length?.frames,
  }
  const writes = WORKFLOW_FIELDS.flatMap((field) => writesOf(workflow.mapping[field] ?? [], values[field]))
  const graph = copyGraph(workflow.graph)
  for (const { node, input, value } of writes) graph[node].inputs[input] = value
  return {
    workflow: workflow.id,
    version: workflow.version,
    ignored: ignoredFields(workflow, request),
    seed: isMapped(workflow, 'seed') ? (values.seed as number) : null,
    steps: isMapped(workflow, 'steps') ? ((values.steps as number | undefined) ?? null) : null,
    writes,
    graph,
    ...(fitted.size ? { size: fitted.size } : {}),
    ...(fitted.length ? { lengthS: fitted.length.lengthS } : {}),
  }
}

function writesOf(targets: readonly Target[], value: string | number | undefined): GraphWrite[] {
  if (value === undefined) return []
  return targets.map(([node, input]) => ({ node, input, value }))
}

const REQUESTED: Partial<Record<WorkflowField, keyof Submission>> = {
  prompt: 'prompt',
  negative_prompt: 'negativePrompt',
  width: 'width',
  height: 'height',
  length: 'lengthS',
  seed: 'seed',
  steps: 'steps',
}

/** The requested fields the workflow does not map, in field order. */
export function ignoredFields(workflow: ResolvableWorkflow, request: Submission): WorkflowField[] {
  return WORKFLOW_FIELDS.filter((field) => {
    const key = REQUESTED[field]
    const value = key === undefined ? undefined : request[key]
    return value !== undefined && value !== '' && !isMapped(workflow, field)
  })
}

function drawnSeed([low, high]: [number, number], randomSeed: (range: [number, number]) => number): number {
  const seed = randomSeed([low, high])
  if (seed < low || seed > high) throw new Error(`the random seed ${seed} is outside the workflow's seed range`)
  return seed
}

function refusal(field: string, rule: string, params: Record<string, string | number>): { refused: Refusal[] } {
  return { refused: [{ field, rule, params }] }
}
