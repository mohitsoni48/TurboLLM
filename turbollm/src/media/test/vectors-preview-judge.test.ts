// mgen_preview_judge: the judge's own cases (self-check), then the planned domain/preview-throttle.ts driven over each
// case's arrival timeline on a manual clock, its deliveries judged by the same judge.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArrivalClock } from './test-support/arrival-clock'
import { caseCriteria, seamClass, vectorTestName } from './test-support/vector-cases'
import { loadVectors, MGEN_VALUES } from './test-support/vectors'
import { type JudgeVerdict, judgePreviewLog, type PreviewEntry, type PreviewLog } from './test-support/vectors-judges'

interface PreviewThrottle {
  offer(frame: number): void
}

type PreviewThrottleClass = new (options: {
  maxPerSecond: number
  clock: { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }
  deliver: (frame: number) => void
}) => PreviewThrottle

const vectors = loadVectors<PreviewLog, JudgeVerdict>('mgen_preview_judge')

/** Time after the last arrival the clock runs on, so a frame held in the latest-wins slot is delivered. */
const DRAIN_MS = 5000

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry, 'judge self-check'), () => {
    assert.deepEqual(judgePreviewLog(entry.input), entry.expect)
  })
}

/** Offers each arrival at its time and records every delivery with the clock time it happened. */
function deliveriesFor(PreviewThrottle: PreviewThrottleClass, arrived: PreviewEntry[]): PreviewEntry[] {
  const clock = new ArrivalClock()
  const delivered: PreviewEntry[] = []
  const throttle = new PreviewThrottle({
    maxPerSecond: MGEN_VALUES.previewMaxPerS,
    clock,
    deliver: (frame) => delivered.push({ frame, at_ms: clock.now() }),
  })
  for (const arrival of [...arrived].sort((a, b) => a.at_ms - b.at_ms)) {
    clock.moveTo(arrival.at_ms)
    throttle.offer(arrival.frame)
  }
  clock.moveTo(clock.now() + DRAIN_MS)
  return delivered
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry, 'throttle over these arrivals passes the judge'), async () => {
    const PreviewThrottle = await seamClass<PreviewThrottleClass>('media/domain/preview-throttle.ts', 'PreviewThrottle', caseCriteria(vectors, entry))

    const delivered = deliveriesFor(PreviewThrottle, entry.input.arrived)

    assert.deepEqual(judgePreviewLog({ arrived: entry.input.arrived, delivered }), { verdict: 'pass', violations: [] })
    const newest = entry.input.arrived.reduce((latest, arrival) => (arrival.at_ms > latest.at_ms ? arrival : latest))
    assert.equal(delivered.at(-1)?.frame, newest.frame, 'the newest frame is delivered once the rate allows')
  })
}
