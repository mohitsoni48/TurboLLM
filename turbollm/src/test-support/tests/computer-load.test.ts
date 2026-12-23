// A vector file read as empty would turn every case in it into no test at all.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { vectors, vectorsMissing } from './computer-load'

test('every approved vector file is read and has cases', { skip: vectorsMissing }, () => {
  for (const name of ['availability', 'browser', 'limits', 'timing', 'navigation', 'risk', 'redaction']) {
    assert.ok(vectors(name).length > 0, name)
  }
})
