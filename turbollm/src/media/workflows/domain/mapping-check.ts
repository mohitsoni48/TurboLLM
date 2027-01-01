// Whether a mapping may be saved, and every problem when not (MGWF-C-044, MGWF-C-047, MGWF-C-105), in field order.
// Target kinds come from ComfyUI's node definition listing when it describes the input, else from the file's literal.
import type { Mode } from '../../domain/values'
import { type Graph, hasTarget, inputsOf, isWholeNumber, type NodeListing, type Target } from './graph'
import type { Mapping } from './proposal'
import { isImageMode, WORKFLOW_FIELDS, type WorkflowField } from './values'

type TargetKind = 'text' | 'whole_number' | 'image' | 'other'

export type MappingProblem =
  | { problem: 'required'; field: WorkflowField }
  | { problem: 'image_in_text_mode'; field: WorkflowField }
  | { problem: 'missing_target'; field: WorkflowField; node: string; input: string }
  | { problem: 'type'; field: WorkflowField; node: string; input: string; takes: TargetKind }

const FIELD_KINDS: Record<WorkflowField, TargetKind> = {
  prompt: 'text',
  negative_prompt: 'text',
  input_image: 'image',
  width: 'whole_number',
  height: 'whole_number',
  length: 'whole_number',
  seed: 'whole_number',
  steps: 'whole_number',
}

export function checkMapping(request: { graph: Graph; mode: Mode; mapping: Mapping; listing: NodeListing | null }): { problems: MappingProblem[] } {
  const problems: MappingProblem[] = []
  for (const field of WORKFLOW_FIELDS) {
    const targets = request.mapping[field] ?? []
    problems.push(...modeProblems(field, targets, request.mode))
    problems.push(...targetProblems(field, targets, request.graph, request.listing ?? {}))
  }
  return { problems }
}

function modeProblems(field: WorkflowField, targets: readonly Target[], mode: Mode): MappingProblem[] {
  const imageMode = isImageMode(mode)
  if (targets.length === 0 && (field === 'prompt' || (field === 'input_image' && imageMode))) return [{ problem: 'required', field }]
  if (targets.length > 0 && field === 'input_image' && !imageMode) return [{ problem: 'image_in_text_mode', field }]
  return []
}

function targetProblems(field: WorkflowField, targets: readonly Target[], graph: Graph, listing: NodeListing): MappingProblem[] {
  const problems: MappingProblem[] = []
  for (const [node, input] of targets) {
    if (!hasTarget(graph, [node, input])) {
      problems.push({ problem: 'missing_target', field, node, input })
      continue
    }
    const takes = targetKind(graph, listing, node, input)
    if (takes !== FIELD_KINDS[field]) problems.push({ problem: 'type', field, node, input, takes })
  }
  return problems
}

function targetKind(graph: Graph, listing: NodeListing, nodeId: string, name: string): TargetKind {
  const definition = listing[graph[nodeId].class_type]
  const spec = definition?.input.required?.[name] ?? definition?.input.optional?.[name]
  if (spec) return listedKind(spec)
  const value = inputsOf(graph, nodeId)[name]
  if (typeof value === 'string') return 'text'
  return isWholeNumber(value) ? 'whole_number' : 'other'
}

function listedKind(spec: readonly unknown[]): TargetKind {
  const [kind, options] = spec
  if (Array.isArray(kind)) return (options as { image_upload?: boolean } | undefined)?.image_upload ? 'image' : 'other'
  if (kind === 'STRING') return 'text'
  return kind === 'INT' ? 'whole_number' : 'other'
}
