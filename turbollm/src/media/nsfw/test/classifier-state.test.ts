// flow:mgnb-classifier-state-host on the daemon (MGNB-C-105; plan section 2, domain/classifier-state.ts and
// nsfw-state-board.ts): the `nsfw.classifier` block of the media generation status and its `mgnb.state` pushes read
// `off` with the setting off and no forwarding device asking, `checking` with the whole count of pending wanted items
// right after the setting is turned on over a backlog of 1,200 (the pre-feature store of SF-10), a count that never
// rises, then `ready`. The locale formatting of the count and the state line are the web target's half; each state
// read here is the input of vector mgnb_classifier_state cs-001, cs-003 to cs-006.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootOnDataDir } from '../../test/test-support/forward-restart'
import { until } from '../../test/test-support/forward-wait'
import { TestBackend } from '../../test/test-support/test-backend'
import { classifierInstall, FakeClassifier } from './test-support/fake-classifier'
import { nsfwStatus, setBlur } from './test-support/nsfw-daemon'
import { nsfwImage } from './test-support/nsfw-spec'
import { preFeatureStore } from './test-support/pre-feature-store'

const BACKLOG = 1200
const MINUTE_MS = 60_000
/** How often the count is read while the backlog is judged (checks.md reads it every second). */
const SAMPLE_EVERY_MS = 200

function stateOf(data: Record<string, unknown>): unknown {
  return (data.classifier as { state?: unknown } | undefined)?.state
}

/** The counts the status reads while it says checking, read every SAMPLE_EVERY_MS until it says anything else. */
async function sampleCountsUntilDone(read: () => ReturnType<typeof nsfwStatus>): Promise<number[]> {
  const counts: number[] = []
  for (;;) {
    const status = await read()
    if (status.classifier.state !== 'checking') return counts
    counts.push(Number(status.classifier.count))
    await new Promise((resolve) => setTimeout(resolve, SAMPLE_EVERY_MS))
  }
}

test('MGNB-C-012.3 MGNB-C-012.4 MGNB-C-012.1 flow:mgnb-classifier-state-host off with the setting off, checking 1,200 right after it is turned on, a count that never rises as items are judged, then ready', { timeout: 300_000 }, async (t) => {
  const base = Date.now() - BACKLOG * MINUTE_MS
  const store = await preFeatureStore({ safe: nsfwImage('image-safe.png') }, Array.from({ length: BACKLOG }, (_, n) => ({ content: 'safe', createdAt: base + n * MINUTE_MS })))
  const classifier = new FakeClassifier().hold()
  const daemon = await bootOnDataDir(store.dataDir, { backends: { test: new TestBackend() }, nsfw: { install: classifierInstall(), runtime: classifier } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  await events.opened

  const off = await nsfwStatus(daemon)
  assert.deepEqual({ blur: off.blur, state: off.classifier.state }, { blur: false, state: 'off' }, 'MGNB-C-012.3: off with the setting off and no forwarding device asking')

  await setBlur(daemon, true)
  const checking = await until(async () => {
    const status = await nsfwStatus(daemon)
    return status.classifier.state === 'off' ? undefined : status
  }, 'the state to leave off', 2000)
  assert.deepEqual({ state: checking.classifier.state, count: checking.classifier.count }, { state: 'checking', count: BACKLOG }, 'MGNB-C-012.4: checking with the whole backlog right after turning it on')

  const mark = events.events.length
  const sampled = sampleCountsUntilDone(() => nsfwStatus(daemon))
  classifier.open()
  await events.waitFor((e) => events.events.indexOf(e) >= mark && e.event === 'mgnb.state' && stateOf(e.data) === 'ready', 'the change to ready pushed', 240_000)
  const counts = [BACKLOG, ...(await sampled)]

  const pushedCounts = events.events
    .slice(mark)
    .filter((e) => e.event === 'mgnb.state' && stateOf(e.data) === 'checking')
    .map((e) => Number((e.data.classifier as { count?: unknown }).count))
  for (const series of [counts, pushedCounts]) {
    assert.ok(series.every((count) => Number.isInteger(count)), `whole-number counts: ${series.slice(0, 10).join(', ')}`)
    assert.ok(series.every((count, index) => index === 0 || count <= series[index - 1]), `the count never rises: ${series.join(', ').slice(0, 300)}`)
  }
  assert.ok(pushedCounts.length > 1 && (pushedCounts.at(-1) ?? BACKLOG) < BACKLOG, 'the count falls as items are judged, pushed without a reload')
  const ready = await nsfwStatus(daemon)
  assert.deepEqual({ state: ready.classifier.state, left: ready.classifier.count ?? 0 }, { state: 'ready', left: 0 }, 'MGNB-C-012.1: ready with nothing left')
})
