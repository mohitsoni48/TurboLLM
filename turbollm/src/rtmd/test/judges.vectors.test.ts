// Every case of every route-modules vector file (specs/route-modules/validation/vectors/) against the TypeScript port
// of its judge, so the flows judge answers exactly as the approved references do. Each test name carries the criterion
// IDs of its case's note, or of the file's description when the note names none.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  afterCursor,
  bodyRead,
  inventoryDiff,
  malformedAnswer,
  malformedPlacement,
  normalise,
  qualityLimits,
  replayJudge,
  sendRefusalOrder,
  sideCallLog,
  suiteChange,
} from './test-support/judges'
import { type RtmdCase, rtmdVectorFiles } from './test-support/rtmd-spec'

/** Each judge takes its own input shape; the vector file fixes it. */
type Judge = (input: never) => unknown

const JUDGES: Record<string, Judge> = {
  rtmd_after_cursor: afterCursor,
  rtmd_body_read: bodyRead,
  rtmd_inventory_diff: inventoryDiff,
  rtmd_malformed_answer: malformedAnswer,
  rtmd_malformed_placement: malformedPlacement,
  rtmd_normalise: (input: { answer: Parameters<typeof normalise>[0]; environment?: Record<string, string> }) => normalise(input.answer, input.environment),
  rtmd_quality_limits: qualityLimits,
  rtmd_replay_judge: replayJudge,
  rtmd_send_refusal_order: sendRefusalOrder,
  rtmd_side_call_log: sideCallLog,
  rtmd_suite_change: suiteChange,
} as Record<string, Judge>

const CRITERION = /RTMD-C-\d{3}(?:\.\d+)?/g

function criteriaOf(description: string, entry: RtmdCase): string {
  const ids = entry.note.match(CRITERION) ?? description.match(CRITERION) ?? []
  return [...new Set(ids)].join(' ')
}

for (const file of rtmdVectorFiles()) {
  describe(`vector:${file.function}`, () => {
    const judge = JUDGES[file.function]
    it(`${file.function} has a judge port`, () => assert.ok(judge, `no TypeScript port of ${file.function}`))
    for (const entry of file.cases) {
      it(`${criteriaOf(file.description, entry)} vector:${file.function}/${entry.id} ${entry.note}`, () => {
        assert.deepEqual(judge(entry.input as never), entry.expect)
      })
    }
  })
}
