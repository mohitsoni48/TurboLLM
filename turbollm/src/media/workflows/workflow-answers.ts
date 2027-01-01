// The shapes the workflow routes answer for a staged file and for refused saves (plan section 6): the node list, the
// proposal for every mode with its ranges, and each problem as `{ code, field, params }` with the `mgwf.` key.
import { MODES, type Mode } from '../domain/values'
import type { Graph } from './domain/graph'
import type { MappingProblem } from './domain/mapping-check'
import { proposeMapping } from './domain/proposal'
import type { FieldRangeResult } from './domain/ranges'
import { fullMapping, settleFields } from './domain/workflow-record'

export interface Problem {
  code: string
  field?: string
  params: Record<string, unknown>
}

/** Each node's type, its title as text, and its input names. */
export function nodesOf(graph: Graph): Record<string, { type: string; title: string | null; inputs: string[] }> {
  return Object.fromEntries(Object.entries(graph).map(([id, node]) => [id, { type: node.class_type, title: node._meta?.title ?? null, inputs: Object.keys(node.inputs) }]))
}

/** The mapping step's start: nodes, the proposal per mode, the image ranges and, for a graph with a length target, the
 *  frame settings an imported video workflow starts from. */
export function staged(graph: Graph): Record<string, unknown> {
  const proposals = Object.fromEntries(MODES.map((mode) => [mode, proposeMapping(graph, mode)])) as Record<Mode, ReturnType<typeof proposeMapping>>
  const image = settleFields('imported', 'text_to_image', graph, fullMapping(proposals.text_to_image), {})
  const video = settleFields('imported', 'text_to_video', graph, fullMapping(proposals.text_to_video), {})
  const frames = video.ok && video.settled.ranges.length ? video.settled.frames : null
  return { nodes: nodesOf(graph), proposals, ranges: image.ok ? image.settled.ranges : {}, frames }
}

export function mappingProblems(problems: readonly MappingProblem[], mode: Mode): Problem[] {
  return problems.map((problem) => {
    const { problem: kind, ...rest } = problem
    const params: Record<string, unknown> = { ...rest, mode }
    if (problem.problem === 'type') params.type = problem.takes
    return { code: `mgwf.mapping.error.${kind}`, field: problem.field, params }
  })
}

export function rangeProblem(refusal: Extract<FieldRangeResult, { refused: string }>): Problem {
  return { code: refusal.refused, field: refusal.params.field, params: { ...refusal.params } }
}
