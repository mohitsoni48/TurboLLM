// A workflow's readiness against ComfyUI's node definition listing (MGWF-C-010, MGWF-C-103). No usable listing (the
// backend not ready, or a backend that has none) reads `not_checked` (SF-26). When several fail, `nodes_missing` is
// reported, else `invalid`, else `models_missing`; missing model files of listed loaders are named with
// `nodes_missing` too.
import { type Graph, inputsOf, LOADER_FOLDERS, type NodeListing } from './graph'

export type ReadinessState = 'ready' | 'models_missing' | 'nodes_missing' | 'invalid' | 'not_checked'

export interface ModelFile {
  name: string
  folderKind: string
}

export interface Readiness {
  state: ReadinessState
  missingModels: ModelFile[]
  missingNodes: string[]
  reason: string | null
}

export const NOT_CHECKED: Readiness = { state: 'not_checked', missingModels: [], missingNodes: [], reason: null }

export const NO_OUTPUT_REASON = 'mgwf.import.error.no_output'

export function computeReadiness(request: { graph: Graph; listing: NodeListing | null; manifestModels: readonly ModelFile[] }): Readiness {
  const { graph, listing } = request
  if (listing === null) return NOT_CHECKED
  const missingNodes = [...new Set(Object.values(graph).map((node) => node.class_type).filter((type) => !(type in listing)))].sort()
  const missingModels = absentModels(graph, listing, request.manifestModels)
  if (missingNodes.length > 0) return { state: 'nodes_missing', missingModels, missingNodes, reason: null }
  if (!Object.values(graph).some((node) => listing[node.class_type]?.output_node === true)) {
    return { state: 'invalid', missingModels, missingNodes: [], reason: NO_OUTPUT_REASON }
  }
  if (missingModels.length > 0) return { state: 'models_missing', missingModels, missingNodes: [], reason: null }
  return { state: 'ready', missingModels: [], missingNodes: [], reason: null }
}

function absentModels(graph: Graph, listing: NodeListing, manifestModels: readonly ModelFile[]): ModelFile[] {
  const manifestFolders = new Map(manifestModels.map((model) => [model.name, model.folderKind]))
  const missing = new Map<string, string>()
  for (const [nodeId, node] of Object.entries(graph)) {
    const definition = listing[node.class_type]
    if (!definition) continue
    for (const [inputName, folder] of Object.entries(LOADER_FOLDERS[node.class_type] ?? {})) {
      const fileName = inputsOf(graph, nodeId)[inputName]
      if (typeof fileName === 'string' && !listedOptions(definition, inputName).includes(fileName)) {
        missing.set(fileName, manifestFolders.get(fileName) ?? folder)
      }
    }
  }
  return [...missing.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, folderKind]) => ({ name, folderKind }))
}

/** The file names a loader input lists (its first spec element, a list of options). */
function listedOptions(definition: NodeListing[string], inputName: string): unknown[] {
  const spec = definition.input.required?.[inputName] ?? definition.input.optional?.[inputName]
  return Array.isArray(spec?.[0]) ? (spec[0] as unknown[]) : []
}
