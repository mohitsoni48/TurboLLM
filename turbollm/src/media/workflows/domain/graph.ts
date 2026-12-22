// ComfyUI API-format graphs as the workflow modules read them (MGWF-C-104, MGWF-C-105): an object of node ID to
// `{ class_type, inputs }`. An input value that is a two-element list of a node ID string and an output index is a
// link; anything else is a literal the file holds.

export interface GraphNode {
  class_type: string
  inputs: Record<string, unknown>
  _meta?: { title?: string }
}

export type Graph = Record<string, GraphNode>

/** A node definition listing in ComfyUI's `/object_info` format. */
export type NodeListing = Record<string, NodeDefinition>

export interface NodeDefinition {
  input: { required?: Record<string, unknown[]>; optional?: Record<string, unknown[]> }
  output?: unknown[]
  output_node?: boolean
}

/** One input of one node a field's value is written into. */
export type Target = [nodeId: string, input: string]

/** The model folder kind each built-in loader input lists. */
export const LOADER_FOLDERS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  CheckpointLoaderSimple: { ckpt_name: 'checkpoints' },
  UNETLoader: { unet_name: 'diffusion_models' },
  CLIPLoader: { clip_name: 'text_encoders' },
  VAELoader: { vae_name: 'vae' },
  CLIPVisionLoader: { clip_name: 'clip_vision' },
  LoraLoader: { lora_name: 'loras' },
}

export function isLink(value: unknown): value is [string, number] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && Number.isInteger(value[1])
}

export function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

export function inputsOf(graph: Graph, nodeId: string): Record<string, unknown> {
  return graph[nodeId]?.inputs ?? {}
}

export function linkedNode(graph: Graph, nodeId: string, name: string): string | null {
  const value = inputsOf(graph, nodeId)[name]
  return isLink(value) && value[0] in graph ? value[0] : null
}

export function hasTarget(graph: Graph, [nodeId, name]: Target): boolean {
  return nodeId in graph && name in inputsOf(graph, nodeId)
}

function nodeOrder(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a)
  const bNumeric = /^\d+$/.test(b)
  if (aNumeric && bNumeric) return Number(a) - Number(b)
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

/** Targets once each, numeric node IDs first in number order, then by input name. */
export function sortedTargets(targets: readonly Target[]): Target[] {
  const unique = new Map(targets.map((target) => [`${target[0]}\u0000${target[1]}`, target] as const))
  return [...unique.values()].sort((a, b) => nodeOrder(a[0], b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
}

/** A deep copy of a graph (data only). */
export function copyGraph(graph: Graph): Graph {
  return structuredClone(graph)
}
