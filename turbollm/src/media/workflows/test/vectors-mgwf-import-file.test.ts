// mgwf_import_file over the planned domain/import-file.ts: size before parse, JSON, editor format, API shape, node
// count and links, in that order; plus the too-deeply nested file of SF-36.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { type Graph, largeFiles, loadMgwfVectors, mgwfCaseCriteria, mgwfFixtureBytes, mgwfVectorTestName } from './test-support/mgwf-spec'

type ImportCheck =
  | { result: 'accepted'; nodes: number; graph: Graph }
  | { result: 'refused'; message: string; params: Record<string, string | number> }

type CheckImportFile = (bytes: Uint8Array) => ImportCheck

interface VectorFile {
  graph?: string
  file?: string
  text?: string
  generated_nodes?: number
  padded_to_bytes?: number
}

type VectorResult = { result: 'accepted'; nodes: number } | { result: 'refused'; message: string; params: Record<string, string | number> }

const vectors = loadMgwfVectors<VectorFile, VectorResult>('mgwf_import_file')

/** The generated chain graphs of `generated_nodes`, as the fixture generator writes them at test time. */
const GENERATED: Record<number, string> = { 1000: 'nodes-at-limit.json', 1001: 'nodes-over-limit.json' }

function fileBytes(input: VectorFile): Buffer {
  const content = contentOf(input)
  if (input.padded_to_bytes === undefined) return content
  return Buffer.concat([content, Buffer.alloc(input.padded_to_bytes - content.length, ' ')])
}

function contentOf(input: VectorFile): Buffer {
  if (input.graph !== undefined) return mgwfFixtureBytes(`graphs/${input.graph}`)
  if (input.file !== undefined) return mgwfFixtureBytes(input.file)
  if (input.generated_nodes !== undefined) {
    const name = GENERATED[input.generated_nodes]
    assert.ok(name, `no generated file holds ${input.generated_nodes} nodes`)
    return readFileSync(join(largeFiles(), name))
  }
  return Buffer.from(input.text ?? '', 'utf8')
}

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const checkImportFile = await seamFunction<CheckImportFile>('media/workflows/domain/import-file.ts', 'checkImportFile', mgwfCaseCriteria(vectors, entry))
    const bytes = fileBytes(entry.input)
    const checked = checkImportFile(new Uint8Array(bytes))
    if (checked.result === 'accepted') {
      const { graph, ...counted } = checked
      assert.deepEqual(counted, entry.expect)
      assert.deepEqual(graph, JSON.parse(bytes.toString('utf8')), 'the accepted graph is the file content')
      return
    }
    assert.deepEqual(checked, entry.expect)
  })
}

test('MGWF-C-042.6 SF-36 a too-deeply nested file within the size cap is refused with the existing invalid-file refusal', async () => {
  const checkImportFile = await seamFunction<CheckImportFile>('media/workflows/domain/import-file.ts', 'checkImportFile', 'MGWF-C-042.6')
  const deep = readFileSync(join(largeFiles(), 'deep-nesting.json'))
  assert.deepEqual(checkImportFile(new Uint8Array(deep)), { result: 'refused', message: 'mgwf.import.error.not_a_graph', params: {} })
})
