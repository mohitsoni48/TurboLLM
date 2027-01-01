// Judge self-check: the TypeScript `errs_warn_lines` the error-surfacing suites judge their captured logs with agrees
// with every approved case in the file (wl-001 to wl-024 at contract 12), so a check that passes it passes the reference.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type JudgedLine, judgeWarnLines, type WarnLineExpectation } from '../test-support/errs/warn-lines'
import { loadErrsVectors } from '../test-support/errs/vectors'

const FILE = loadErrsVectors<{ lines: JudgedLine[]; expect: WarnLineExpectation }, { verdict: string; violations: string[] }>('errs_warn_lines')

for (const entry of FILE.cases) {
  test(`${entry.note.match(/ERRS-[CW]-\d{3}(?:\.\d+)?/)?.[0] ?? 'ERRS-C-101'} vector:errs_warn_lines/${entry.id} judge self-check: ${entry.note}`, () => {
    const violations = judgeWarnLines(entry.input.lines, entry.input.expect)
    assert.deepEqual({ verdict: violations.length === 0 ? 'pass' : 'fail', violations }, entry.expect)
  })
}
