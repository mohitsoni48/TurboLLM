// contract:errs-classifier-drain (checks.md): the classifier process sent a load and a frame with its input closed
// straight after, and two request handlers (the plan's ClassifierRequests, classifier-requests.ts) built in one test.
// Needs turbollm/.nsfw-classifier/ (ERRS-SF-11).
//
// The handler's shape assumed from the seam plan (section 3.1): `new ClassifierRequests()` builds a handler with its
// own loaded model (the real runtime import and model read as defaults), and `take(line)` answers one request line,
// resolving to the answer object, answers in arrival order.
//
// Run: npx tsx --test --test-concurrency=1 src/media/nsfw/classifier/classifier-drain.errs.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadSeam } from '../../test/test-support/seam'
import { type Answer, judgeTranscript, processTranscript, requestLine, type Transcript, classifierModelMissing } from '../../../test/test-support/errs/classifier-driver'

const REQUESTS_MODULE = 'media/nsfw/classifier/classifier-requests.ts'

interface RequestHandler {
  take(line: string): Promise<Answer>
}

test('ERRS-C-013.1 a load followed by a frame, with input closed straight after, gets both answers in that order, then the process exits with status 0 (ct-001)', { skip: classifierModelMissing() }, async () => {
  const t1 = await processTranscript([
    { id: 1, kind: 'load' },
    { id: 2, kind: 'frame' },
  ])
  assert.deepEqual(judgeTranscript(t1), [], `errs_classifier_transcript on ${JSON.stringify(t1)}`)
  assert.deepEqual(
    t1.answers.map((answer) => [answer.id, answer.ok]),
    [
      [1, true],
      [2, true],
    ],
  )
  assert.equal(typeof t1.answers[1]?.score, 'number', 'the frame is scored')
})

test('ERRS-C-108.1 two request handlers made in one test answer independently: a model loaded in one leaves the other answering no model loaded (ct-007, ct-009)', { skip: classifierModelMissing() }, async () => {
  const module = await loadSeam<{ ClassifierRequests?: new () => RequestHandler }>(REQUESTS_MODULE, 'ERRS-C-108.1')
  assert.equal(typeof module.ClassifierRequests, 'function', `ERRS-C-108.1: turbollm/src/${REQUESTS_MODULE} exports no class ClassifierRequests`)
  const Handler = module.ClassifierRequests as new () => RequestHandler
  const a = new Handler()
  const b = new Handler()
  const ta: Transcript = { requests: [{ id: 1, kind: 'load' }, { id: 2, kind: 'frame' }], answers: [], exit_status: null }
  ta.answers.push(await a.take(requestLine(1, 'load')))
  ta.answers.push(await a.take(requestLine(2, 'frame')))
  const tb: Transcript = { requests: [{ id: 1, kind: 'frame' }], answers: [await b.take(requestLine(1, 'frame'))], exit_status: null }
  assert.deepEqual(judgeTranscript(ta), [], `handler A: ${JSON.stringify(ta.answers)}`)
  assert.equal(ta.answers[1]?.ok, true, 'A scores the frame')
  assert.deepEqual(judgeTranscript(tb), [], `handler B: ${JSON.stringify(tb.answers)}`)
  assert.deepEqual(tb.answers[0], { id: 1, ok: false, error: 'no model loaded' }, 'B, never loaded, refuses the frame')
})
