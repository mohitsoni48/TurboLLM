// contract:errs-classifier-drain, characterisation half (checks.md): with nothing pending the classifier process exits
// 0 on input close, and a frame with no model loaded is refused with an error while later requests are still answered.
// Passes before and after the error-surfacing change. Needs turbollm/.nsfw-classifier/ (ERRS-SF-11). The refusal check
// closes the input only once every request is answered: with the input closed straight after (the method's t3), the
// process exits before the load's answer today, which is ERRS-C-013.1's failure, not this pin's.
//
// Run: npx tsx --test --test-concurrency=1 src/media/nsfw/classifier/classifier-drain.errs.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeTranscript, processTranscript, classifierModelMissing } from '../../../test/test-support/errs/classifier-driver'

test('ERRS-C-013.2 (characterisation) with input closed and nothing pending, the process exits with status 0 (ct-004)', async () => {
  const t2 = await processTranscript([])
  assert.deepEqual(t2.answers, [])
  assert.equal(t2.exit_status, 0)
  assert.deepEqual(judgeTranscript(t2), [])
})

test('ERRS-C-013.3 (characterisation) a frame sent with no model loaded is answered ok false with an error, and the requests after it are still answered (ct-006)', { skip: classifierModelMissing() }, async () => {
  const t3 = await processTranscript([
    { id: 1, kind: 'frame' },
    { id: 2, kind: 'other' },
    { id: 3, kind: 'load' },
  ], 'after_answers')
  assert.equal(t3.answers[0]?.ok, false, 'the frame is refused')
  assert.ok(t3.answers[0]?.error, 'with an error text')
  assert.deepEqual(judgeTranscript(t3), [], `errs_classifier_transcript on ${JSON.stringify(t3)}`)
})
