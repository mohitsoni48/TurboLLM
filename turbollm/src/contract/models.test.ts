// The wire ModelEntry carries the per-layer embedding table size the scanner reports; it is checked
// at compile time (typecheck), the runtime assertion keeps the file a real test.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelEntry } from './models'

test('ModelEntry has an optional perLayerEmbdBytes number', () => {
  const field: ModelEntry['perLayerEmbdBytes'] = 1024
  const absent: ModelEntry['perLayerEmbdBytes'] = undefined
  assert.equal(field, 1024)
  assert.equal(absent, undefined)
})
