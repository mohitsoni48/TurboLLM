// Judge self-check: the TypeScript `errs_delete_flush_judge` agrees with every approved case (df-001 to df-023).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type FlushRecord, judgeFlush } from '../test-support/errs/forward-driver'
import { loadErrsVectors } from '../test-support/errs/vectors'

const FILE = loadErrsVectors<FlushRecord, { verdict: string; violations: string[] }>('errs_delete_flush_judge')

for (const entry of FILE.cases) {
  test(`${entry.note.match(/ERRS-C-\d{3}\.\d+/)?.[0]} vector:errs_delete_flush_judge/${entry.id} judge self-check: ${entry.note}`, () => {
    const violations = judgeFlush(entry.input)
    assert.deepEqual({ verdict: violations.length === 0 ? 'pass' : 'fail', violations }, entry.expect)
  })
}
