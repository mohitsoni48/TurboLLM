// The mapping TurboLLM proposes for an imported graph (MGWF-C-043, MGWF-C-105), walked from the samplers (nodes with
// linked positive and negative inputs): the text encoders reaching each conditioning input, the sampler's seed and
// steps, the size node feeding its latent, and in an image mode each loader's image. Every candidate is proposed; a
// field with none is unmapped (an empty list).
import type { Mode } from '../../domain/values'
import { type Graph, inputsOf, isLink, isWholeNumber, linkedNode, sortedTargets, type Target } from './graph'
import { isImageMode, WORKFLOW_FIELDS, type WorkflowField } from './values'

export type Mapping = Partial<Record<WorkflowField, Target[]>>

const TEXT_INPUTS = ['text', 'prompt']
const LATENT_INPUTS = ['latent_image', 'samples']
const LENGTH_INPUTS = ['length', 'frame_count']

export function proposeMapping(graph: Graph, mode: Mode): Record<WorkflowField, Target[]> {
  const found = Object.fromEntries(WORKFLOW_FIELDS.map((field) => [field, [] as Target[]])) as Record<WorkflowField, Target[]>
  for (const sampler of samplers(graph)) {
    found.prompt.push(...encodersReaching(graph, sampler, 'positive'))
    found.negative_prompt.push(...encodersReaching(graph, sampler, 'negative'))
    found.seed.push(...literalTargets(graph, sampler, ['seed', 'noise_seed']))
    found.steps.push(...literalTargets(graph, sampler, ['steps']))
    const sizeNode = sizeNodeFeeding(graph, sampler)
    if (sizeNode !== null) {
      found.width.push([sizeNode, 'width'])
      found.height.push([sizeNode, 'height'])
      found.length.push(...literalTargets(graph, sizeNode, LENGTH_INPUTS))
    }
  }
  // A node feeding both conditioning inputs (negative through ConditioningZeroOut) holds the prompt alone.
  found.negative_prompt = withoutTargets(found.negative_prompt, found.prompt)
  if (isImageMode(mode)) {
    found.input_image = Object.keys(graph).filter((id) => typeof inputsOf(graph, id).image === 'string').map((id) => [id, 'image'] as Target)
  }
  return Object.fromEntries(WORKFLOW_FIELDS.map((field) => [field, sortedTargets(found[field])])) as Record<WorkflowField, Target[]>
}

/** `targets` less any that is also in \`taken\`. */
export function withoutTargets(targets: readonly Target[], taken: readonly Target[]): Target[] {
  return targets.filter(([node, input]) => !taken.some(([otherNode, otherInput]) => node === otherNode && input === otherInput))
}

function samplers(graph: Graph): string[] {
  return Object.keys(graph).filter((id) => isLink(inputsOf(graph, id).positive) && isLink(inputsOf(graph, id).negative))
}

function encodersReaching(graph: Graph, sampler: string, conditioning: string): Target[] {
  const targets: Target[] = []
  const seen = new Set<string>()
  const pending = [linkedNode(graph, sampler, conditioning)]
  while (pending.length > 0) {
    const nodeId = pending.pop()
    if (nodeId === null || nodeId === undefined || seen.has(nodeId)) continue
    seen.add(nodeId)
    const inputs = inputsOf(graph, nodeId)
    const textInputs = TEXT_INPUTS.filter((name) => typeof inputs[name] === 'string')
    if (textInputs.length > 0) targets.push(...textInputs.map((name) => [nodeId, name] as Target))
    else if (isLink(inputs[conditioning])) pending.push(linkedNode(graph, nodeId, conditioning))
    else pending.push(...Object.keys(inputs).filter((name) => isLink(inputs[name])).map((name) => linkedNode(graph, nodeId, name)))
  }
  return targets
}

function literalTargets(graph: Graph, nodeId: string, names: readonly string[]): Target[] {
  return names.filter((name) => isWholeNumber(inputsOf(graph, nodeId)[name])).map((name) => [nodeId, name] as Target)
}

function sizeNodeFeeding(graph: Graph, sampler: string): string | null {
  const seen = new Set<string>()
  let nodeId = linkedNode(graph, sampler, 'latent_image')
  while (nodeId !== null && !seen.has(nodeId)) {
    seen.add(nodeId)
    const inputs = inputsOf(graph, nodeId)
    if (isWholeNumber(inputs.width) && isWholeNumber(inputs.height)) return nodeId
    const from: string = nodeId
    const next = LATENT_INPUTS.find((name) => isLink(inputs[name]))
    nodeId = next === undefined ? null : linkedNode(graph, from, next)
  }
  return null
}
