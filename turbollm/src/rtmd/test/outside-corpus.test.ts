// contract:rtmd-outside-routes-unchanged (RTMD-C-001.6) and contract:rtmd-shared-reader-unchanged (RTMD-C-011.7) —
// routes outside scope answer as recorded on the base commit, a malformed body included, and none of their cases lists
// a change.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { corpusTests } from './test-support/corpus-runner'
import { OUTSIDE_CASES } from './test-support/outside-cases'

corpusTests('contract:rtmd-outside-routes-unchanged', 'outside', OUTSIDE_CASES, ['RTMD-C-001.6', 'RTMD-C-011.7'])

test('RTMD-C-001.6 RTMD-C-011.7 contract:rtmd-outside-routes-unchanged: no case of a route outside scope lists changedBy', () => {
  assert.deepEqual(OUTSIDE_CASES.filter((definition) => (definition.changedBy ?? []).length > 0).map((definition) => definition.id), [])
})
