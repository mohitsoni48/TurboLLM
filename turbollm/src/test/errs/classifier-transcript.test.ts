// Judge self-check: the TypeScript `errs_classifier_transcript` agrees with every approved case (ct-001 to ct-010).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeTranscript, type Transcript } from '../test-support/errs/classifier-driver'
import { loadErrsVectors } from '../test-support/errs/vectors'

const FILE = loadErrsVectors<Transcript, { verdict: string; violations: string[] }>('errs_classifier_transcript')

for (const entry of FILE.cases) {
  test(`${entry.note.match(/ERRS-C-\d{3}(?:\.\d+)?/)?.[0] ?? 'ERRS-C-108'} vector:errs_classifier_transcript/${entry.id} judge self-check: ${entry.note}`, () => {
    const violations = judgeTranscript(entry.input)
    assert.deepEqual({ verdict: violations.length === 0 ? 'pass' : 'fail', violations }, entry.expect)
  })
}
