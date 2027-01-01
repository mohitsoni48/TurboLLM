// mgwf_import_name over the planned domain/import-name.ts: the name prefilled from the file name, the name rule
// (1 to 80 characters, unique per mode ignoring case, the default's name included) and the per-mode limit of 20.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { loadMgwfVectors, type Mode, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

type NameCheck = { result: 'accepted' } | { result: 'refused'; message: string; params: { mode: Mode; max: number } }

type PrefillName = (fileName: string) => string
type CheckImportName = (request: { mode: Mode; name: string; namesInMode: string[]; importedInMode: number }) => NameCheck
type CheckRename = (request: { mode: Mode; name: string; namesInMode: string[] }) => NameCheck

type VectorRequest =
  | { action: 'import'; file_name: string; mode: Mode; name: string | null; names_in_mode: string[]; imported_in_mode: number }
  | { action: 'rename'; mode: Mode; name: string; names_in_mode: string[] }

const vectors = loadMgwfVectors<VectorRequest, NameCheck & { prefill?: string }>('mgwf_import_name')
const SEAM = 'media/workflows/domain/import-name.ts'

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const criteria = mgwfCaseCriteria(vectors, entry)
    const input = entry.input
    if (input.action === 'rename') {
      const checkRename = await seamFunction<CheckRename>(SEAM, 'checkRename', criteria)
      assert.deepEqual(checkRename({ mode: input.mode, name: input.name, namesInMode: input.names_in_mode }), entry.expect)
      return
    }
    const prefillName = await seamFunction<PrefillName>(SEAM, 'prefillName', criteria)
    const checkImportName = await seamFunction<CheckImportName>(SEAM, 'checkImportName', criteria)
    const prefill = prefillName(input.file_name)
    const checked = checkImportName({ mode: input.mode, name: input.name ?? prefill, namesInMode: input.names_in_mode, importedInMode: input.imported_in_mode })
    assert.deepEqual({ prefill, ...checked }, entry.expect)
  })
}
