// Judge self-check: the TypeScript `errs_channel_end` agrees with every approved case (ce-001 to ce-014).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeChannelEnd, type TimelineEntry } from '../test-support/errs/channel-end'
import { loadErrsVectors } from '../test-support/errs/vectors'

const FILE = loadErrsVectors<{ timeline: TimelineEntry[] }, { verdict: string; violations: string[] }>('errs_channel_end')

for (const entry of FILE.cases) {
  test(`${entry.note.match(/ERRS-C-\d{3}(?:\.\d+)?/)?.[0] ?? 'ERRS-C-110'} vector:errs_channel_end/${entry.id} judge self-check: ${entry.note}`, () => {
    const violations = judgeChannelEnd(entry.input.timeline)
    assert.deepEqual({ verdict: violations.length === 0 ? 'pass' : 'fail', violations }, entry.expect)
  })
}
