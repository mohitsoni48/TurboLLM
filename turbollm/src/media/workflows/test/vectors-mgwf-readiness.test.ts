// mgwf_readiness over the planned domain/readiness.ts: ready, models_missing, nodes_missing, invalid or not_checked
// from ComfyUI's node definition listing; no usable listing (the backend not ready) reads not_checked (SF-26).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LOADER_FOLDERS } from '../../test/test-support/comfy-stub'
import { seamFunction } from '../../test/test-support/seam'
import { fixtureGraph, type Graph, loadMgwfVectors, mgwfCaseCriteria, mgwfVectorTestName, objectInfo } from './test-support/mgwf-spec'

type NodeListing = ReturnType<typeof objectInfo>

interface ModelFile {
  name: string
  folderKind: string
}

type ReadinessState = 'ready' | 'models_missing' | 'nodes_missing' | 'invalid' | 'not_checked'

interface Readiness {
  state: ReadinessState
  missingModels: ModelFile[]
  missingNodes: string[]
  reason: string | null
}

type ComputeReadiness = (request: { graph: Graph; listing: NodeListing | null; manifestModels: ModelFile[] }) => Readiness

interface VectorRequest {
  graph: string
  backend_ready: boolean
  available_models: Record<string, string[]>
  missing_node_types: string[]
  manifest_models: { name: string; folder_kind: string }[]
}

const vectors = loadMgwfVectors<VectorRequest, Record<string, unknown>>('mgwf_readiness')

/** The committed listing without the missing node types, each loader input offering the files of its folder kind. */
function listingOf(input: VectorRequest): NodeListing | null {
  if (!input.backend_ready) return null
  const listing: NodeListing = {}
  for (const [type, definition] of Object.entries(objectInfo())) {
    if (input.missing_node_types.includes(type)) continue
    for (const [name, folder] of Object.entries(LOADER_FOLDERS[type] ?? {})) {
      const spec = definition.input.required?.[name]
      if (spec) spec[0] = input.available_models[folder] ?? []
    }
    listing[type] = definition
  }
  return listing
}

/** The vector's shape; an invalid workflow's missing files are not specified, so they are not compared. */
function vectorResultOf(readiness: Readiness): Record<string, unknown> {
  const result = { readiness: readiness.state, missing_nodes: readiness.missingNodes, reason: readiness.reason }
  if (readiness.state === 'invalid') return result
  return { ...result, missing_models: readiness.missingModels.map((model) => ({ name: model.name, folder_kind: model.folderKind })) }
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const computeReadiness = await seamFunction<ComputeReadiness>('media/workflows/domain/readiness.ts', 'computeReadiness', mgwfCaseCriteria(vectors, entry))
    const input = entry.input
    const manifestModels = input.manifest_models.map((model) => ({ name: model.name, folderKind: model.folder_kind }))
    const readiness = computeReadiness({ graph: fixtureGraph(input.graph), listing: listingOf(input), manifestModels })
    assert.deepEqual(vectorResultOf(readiness), entry.expect)
  })
}
