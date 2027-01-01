// mgwf_mapping_check over the planned domain/mapping-check.ts: every problem that stops a mapping being saved, with
// target kinds from ComfyUI's node definition listing when present, else from the file's literal.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { fixtureGraph, type Graph, loadMgwfVectors, type Mapping, type Mode, mgwfCaseCriteria, mgwfVectorTestName, objectInfo } from './test-support/mgwf-spec'

interface MappingProblem {
  problem: 'required' | 'image_in_text_mode' | 'missing_target' | 'type'
  field: string
  node?: string
  input?: string
  takes?: string
}

type NodeListing = ReturnType<typeof objectInfo>

type CheckMapping = (request: { graph: Graph; mode: Mode; mapping: Mapping; listing: NodeListing | null }) => { problems: MappingProblem[] }

interface VectorRequest {
  graph: string
  mode: Mode
  mapping: Mapping
  listing: boolean
}

const vectors = loadMgwfVectors<VectorRequest, { problems: MappingProblem[] }>('mgwf_mapping_check')

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const checkMapping = await seamFunction<CheckMapping>('media/workflows/domain/mapping-check.ts', 'checkMapping', mgwfCaseCriteria(vectors, entry))
    const { graph, mode, mapping, listing } = entry.input
    assert.deepEqual(checkMapping({ graph: fixtureGraph(graph), mode, mapping, listing: listing ? objectInfo() : null }), entry.expect)
  })
}
