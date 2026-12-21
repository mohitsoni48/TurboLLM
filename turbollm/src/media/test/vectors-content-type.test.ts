// mgen_content_type over the planned domain/content-type.ts: the type is sniffed from the first bytes, never the label.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

type Purpose = 'input' | 'output' | 'register'
type SniffContentType = (head: Uint8Array) => string
type IsAcceptedContent = (type: string, purpose: Purpose) => boolean

const vectors = loadVectors<{ head_hex: string; purpose: Purpose; declared: string }, { type: string; accepted: boolean }>(
  'mgen_content_type',
)

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const criteria = caseCriteria(vectors, entry)
    const sniffContentType = await seamFunction<SniffContentType>('media/domain/content-type.ts', 'sniffContentType', criteria)
    const isAcceptedContent = await seamFunction<IsAcceptedContent>('media/domain/content-type.ts', 'isAcceptedContent', criteria)

    // The declared type is never passed: the signature has no place for it, so it cannot decide the outcome.
    const type = sniffContentType(new Uint8Array(Buffer.from(entry.input.head_hex, 'hex')))

    assert.deepEqual({ type, accepted: isAcceptedContent(type, entry.input.purpose) }, entry.expect)
  })
}
