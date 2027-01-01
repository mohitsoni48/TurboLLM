// mgwf_proposal over the planned domain/proposal.ts: the mapping proposed for an imported graph, walked from its
// samplers, with all eight fields present and an empty list for an unmapped one.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { fixtureGraph, type Graph, loadMgwfVectors, type Mapping, type Mode, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

type ProposeMapping = (graph: Graph, mode: Mode) => Mapping

const vectors = loadMgwfVectors<{ graph: string; mode: Mode }, { mapping: Mapping }>('mgwf_proposal')

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const proposeMapping = await seamFunction<ProposeMapping>('media/workflows/domain/proposal.ts', 'proposeMapping', mgwfCaseCriteria(vectors, entry))
    assert.deepEqual({ mapping: proposeMapping(fixtureGraph(entry.input.graph), entry.input.mode) }, entry.expect)
  })
}
