// Whether an imported workflow file is kept, or refused with which message (MGWF-C-041, MGWF-C-042, MGWF-C-104).
// The file is untrusted data, checked in this order: size before it is read whole; nesting depth by a byte scan
// outside strings before it is parsed (SF-36: too deep is not a graph); JSON; editor format (top-level `nodes` and
// `links` lists); API shape (every entry a node type string and an inputs object); node count; links to existing nodes.
import { type Graph, isLink } from './graph'
import { MGWF_VALUES } from './values'

export type ImportRefusalKey =
  | 'mgwf.import.error.too_large'
  | 'mgwf.import.error.not_json'
  | 'mgwf.import.error.ui_format'
  | 'mgwf.import.error.not_a_graph'
  | 'mgwf.import.error.too_many_nodes'
  | 'mgwf.import.error.broken_link'

export type ImportCheck =
  | { result: 'accepted'; nodes: number; graph: Graph }
  | { result: 'refused'; message: ImportRefusalKey; params: Record<string, string | number> }

export function checkImportFile(bytes: Uint8Array): ImportCheck {
  if (bytes.length > MGWF_VALUES.importMaxBytes) return refused('mgwf.import.error.too_large', { max: MGWF_VALUES.importMaxBytes })
  if (nestingDepth(bytes) > MGWF_VALUES.importMaxDepth) return refused('mgwf.import.error.not_a_graph')
  const parsed = parseJson(new TextDecoder().decode(bytes))
  if (!parsed.ok) return refused('mgwf.import.error.not_json')
  return checkGraph(parsed.value)
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

const OPEN_BRACE = 0x7b
const OPEN_BRACKET = 0x5b
const CLOSE_BRACE = 0x7d
const CLOSE_BRACKET = 0x5d
const QUOTE = 0x22
const BACKSLASH = 0x5c

/** The deepest nesting of objects and lists, counted outside strings, without parsing. */
export function nestingDepth(bytes: Uint8Array): number {
  const scan = { depth: 0, deepest: 0, inString: false, escaped: false }
  for (const byte of bytes) {
    if (scan.inString) stringByte(scan, byte)
    else structureByte(scan, byte)
  }
  return scan.deepest
}

interface DepthScan {
  depth: number
  deepest: number
  inString: boolean
  escaped: boolean
}

function stringByte(scan: DepthScan, byte: number): void {
  if (scan.escaped) scan.escaped = false
  else if (byte === BACKSLASH) scan.escaped = true
  else if (byte === QUOTE) scan.inString = false
}

function structureByte(scan: DepthScan, byte: number): void {
  if (byte === QUOTE) scan.inString = true
  else if (byte === OPEN_BRACE || byte === OPEN_BRACKET) scan.deepest = Math.max(scan.deepest, ++scan.depth)
  else if (byte === CLOSE_BRACE || byte === CLOSE_BRACKET) scan.depth--
}

function checkGraph(value: unknown): ImportCheck {
  if (isEditorFormat(value)) return refused('mgwf.import.error.ui_format')
  if (!isApiGraph(value)) return refused('mgwf.import.error.not_a_graph')
  const nodeCount = Object.keys(value).length
  if (nodeCount > MGWF_VALUES.importMaxNodes) return refused('mgwf.import.error.too_many_nodes', { max: MGWF_VALUES.importMaxNodes })
  const broken = brokenLink(value)
  if (broken) return refused('mgwf.import.error.broken_link', broken)
  return { result: 'accepted', nodes: nodeCount, graph: value }
}

function isEditorFormat(value: unknown): boolean {
  if (!isPlainObject(value)) return false
  return Array.isArray(value.nodes) && Array.isArray(value.links)
}

function isApiGraph(value: unknown): value is Graph {
  if (!isPlainObject(value) || Object.keys(value).length === 0) return false
  return Object.values(value).every((node) => isPlainObject(node) && typeof node.class_type === 'string' && isPlainObject(node.inputs))
}

function brokenLink(graph: Graph): { node: string; target: string } | null {
  for (const [nodeId, node] of Object.entries(graph)) {
    for (const value of Object.values(node.inputs)) {
      if (isLink(value) && !(value[0] in graph)) return { node: nodeId, target: value[0] }
    }
  }
  return null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function refused(message: ImportRefusalKey, params: Record<string, string | number> = {}): ImportCheck {
  return { result: 'refused', message, params }
}
