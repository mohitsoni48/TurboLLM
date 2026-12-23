// TSUP-C-020.3 (flow:tsup-forwarder-restart-keeps-seams; docs/dexter/test-support-web-typescript-plan.md section 4.2:
// `restartForwarder()` calls `restartMediaDaemon(pair.forwarder)`, which keeps F's clock and nsfw seam).
//
// The clock: after the restart, F's first forwarded submission has its answer dropped, so F waits before retrying it
// (forward-link.ts `withRetries`). That wait is a timer of F's media clock: with F's manual clock kept the retry is
// sent only once the test advances that clock; with the clock lost it is sent on real time.
//
// The nsfw seam: a forwarding device never loads or asks its own classifier (nsfw-module.ts:56-71 builds only the
// forwarded side there, and F's classifier state is its media host's), so no request to F shows which classifier it
// was booted with. The check reads the restarted F's boot seam instead.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=60000 src/media/test/forward-restart-seams.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifierInstall, FakeClassifier } from '../nsfw/test/test-support/fake-classifier'
import { bootLinkPair, chatSubmission, chatWithMessages } from './test-support/forward-pair'
import { until } from './test-support/forward-wait'
import { track } from './test-support/gpu-requests'
import { ManualClock } from './test-support/media-daemon'

const FORWARDED_JOBS = '/api/link/v1/media-generation/jobs'
const ATTEMPT_DEADLINE_MS = 15_000

/** A manual clock that tells which of its timers were set after a mark, so the test advances only to timers the
 *  restarted daemon set, never to a stopped daemon's. */
class MarkedClock extends ManualClock {
  private readonly due = new Map<number, { at: number; serial: number }>()
  private serial = 0

  override setTimeout(fn: () => void, ms: number): number {
    const id: number = super.setTimeout(() => {
      this.due.delete(id)
      fn()
    }, ms)
    this.due.set(id, { at: this.now() + ms, serial: ++this.serial })
    return id
  }

  override clearTimeout(handle: unknown): void {
    this.due.delete(handle as number)
    super.clearTimeout(handle)
  }

  /** The serial of the last timer set so far. */
  mark(): number {
    return this.serial
  }

  /** Moves the clock to the earliest pending timer set after `mark`, running it; false when there is none. */
  advanceToNextTimerAfter(mark: number): boolean {
    const later = [...this.due.values()].filter((timer) => timer.serial > mark).map((timer) => timer.at)
    if (later.length === 0) return false
    this.advance(Math.max(0, Math.min(...later) - this.now()))
    return true
  }
}

test('TSUP-C-020.3 a restarted forwarding device keeps its manual clock and its nsfw seam', async (t) => {
  const clock = new MarkedClock()
  const classifier = new FakeClassifier()
  const install = classifierInstall()
  const pair = await bootLinkPair({ forwarderClock: clock, forwarderNsfw: { install, runtime: classifier } })
  t.after(() => pair.stop())

  const forwarder = await pair.restartForwarder()
  const mark = clock.mark()
  pair.proxy.dropNextAnswer({ method: 'POST', path: FORWARDED_JOBS })
  const chat = chatWithMessages(forwarder, ['fox'])
  const submitting = track(forwarder.client.submit(chatSubmission('fox', chat.conversation, chat.messages[0])))
  const isSubmission = (r: { method: string; path: string }) => r.method === 'POST' && r.path === FORWARDED_JOBS
  await pair.proxy.waitForRequests(isSubmission, 1, 'F’s first submission reaching H', ATTEMPT_DEADLINE_MS)

  const advances = { beforeRetry: 0 }
  await until(
    () => {
      if (pair.proxy.requestsTo(FORWARDED_JOBS, 'POST').length >= 2) return true
      if (clock.advanceToNextTimerAfter(mark)) advances.beforeRetry++
      return undefined
    },
    'F to retry the submission whose answer was dropped',
    ATTEMPT_DEADLINE_MS,
  )
  const answer = await submitting.result

  assert.ok(advances.beforeRetry > 0, 'F retried on real time: the restarted F set no timer on the manual clock it was first booted with')
  assert.equal(pair.proxy.requestsTo(FORWARDED_JOBS, 'POST').length, 2, 'F sent its submission twice: the dropped one and one retry')
  assert.ok(answer.ok && answer.value.status >= 200 && answer.value.status < 300, `the retried submission was not accepted: ${submitting.describe()}`)
  assert.equal(forwarder.seam.media.nsfw?.runtime, classifier, 'the restarted F keeps the fake classifier of its first boot')
  assert.equal(forwarder.seam.media.nsfw?.install, install, 'the restarted F keeps the classifier install of its first boot')
})
