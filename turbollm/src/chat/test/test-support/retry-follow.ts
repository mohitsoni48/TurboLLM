// The part Retry follow-up of CHEF-C-012 (CHEF-C-113): a forced reply whose part ended, a Retry whose new job is held
// at its first step, and a probe of the process's unhandled rejections while the test runs.
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { ChatMediaRig } from '../../media/test/test-support/chat-media-rig'
import { type AcceptedForcedSend, FEATURE_DEADLINE_MS, sendForced } from '../../media/test/test-support/forced-send'
import { waitUntil } from '../../../media/test/test-support/jobs-capture'

/** Records every unhandled rejection from now until the test ends. */
export function unhandledRejections(t: TestContext): unknown[] {
  const seen: unknown[] = []
  const record = (reason: unknown) => seen.push(reason)
  process.on('unhandledRejection', record)
  t.after(() => {
    process.off('unhandledRejection', record)
  })
  return seen
}

/** Lets pending promise callbacks and timers of the settle run (a rejection is reported after the microtask queue). */
export async function settleTurns(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 20))
}

export interface RetriedPart {
  forced: AcceptedForcedSend
  conv: string
  retriedJobId: string
}

/** A finished forced `/image` reply, then a Retry of its part whose new job is held before its first step. */
export async function retriedHeld(rig: ChatMediaRig): Promise<RetriedPart> {
  const conv = await rig.conversation()
  const forced = await sendForced(rig, conv, { content: 'fox', output: 'image' })
  await rig.ended(forced.jobId)
  await forced.turn.finished()
  rig.backend.next({ holdBeforeStep: 0 })
  const answer = await rig.retryPart(conv, forced.assistantMessageId, forced.partId)
  assert.equal(answer.status, 200, `Retry answered ${answer.status} ${JSON.stringify(answer.body)}`)
  const retriedJobId = answer.body.jobId as string
  await waitUntil(() => rig.backend.accepted.length === 2, 'the retried job reached the backend', FEATURE_DEADLINE_MS)
  return { forced, conv, retriedJobId }
}
