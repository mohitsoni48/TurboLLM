// Verdicts across restarts and upgrades, and items registered from outside a job (MGNB-C-101, MGNB-C-102; plan
// section 3, media-schema.ts step 4, and section 2, nsfw-boot.ts): flow:mgnb-verdict-survives-restart,
// flow:mgnb-upgrade-backlog (on the pre-feature store of SF-10) and contract:mgnb-registered-item-judged (a chat
// import of the gallery). In process a hard kill cannot be had: the daemon's real stop stands in for it, as in the
// parent's restart flows; the replacement boots on the same data folder with a fresh fake classifier.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { archiveOf, chatFileFor } from '../../gallery/test/test-support/gallery-fixtures'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { importedChatId } from '../../gallery/test/test-support/import-harness'
import type { EventLog } from '../../test/test-support/event-log'
import { bootOnDataDir, restartMediaDaemon } from '../../test/test-support/forward-restart'
import { captureDaemonLog } from '../../test/test-support/jobs-capture'
import { bootMediaDaemon, type MediaDaemon } from '../../test/test-support/media-daemon'
import { TestBackend } from '../../test/test-support/test-backend'
import { classifierInstall, FakeClassifier } from './test-support/fake-classifier'
import { verdictLines, verdictLinesOf } from './test-support/nsfw-judges'
import { blurInConfig, finalVerdict, registerItem, runJob, setBlur, verdictNotice, verdictRead } from './test-support/nsfw-daemon'
import { FAKE_VERSION, nsfwFixtureBytes, nsfwImage } from './test-support/nsfw-spec'
import { preFeatureStore } from './test-support/pre-feature-store'

const SAFE_SECOND_RED = 26
/** A bounded wait for something that must not happen (a run, a judging); every other wait counts an effect. */
const QUIET_MS = 1500
const MINUTE_MS = 60_000

/** The daemon a test runs now (replaced by each restart), stopped when the test ends. */
class Running {
  daemon!: MediaDaemon
  events!: EventLog

  constructor(t: TestContext) {
    t.after(() => this.daemon?.stop())
  }

  async use(daemon: MediaDaemon): Promise<void> {
    this.daemon = daemon
    this.events = daemon.subscribe()
    await this.events.opened
  }
}

test('MGNB-C-010.2 MGNB-C-010.3 MGNB-C-010.12 flow:mgnb-verdict-survives-restart a verdict keeps its version and time over a restart, a pending item is judged after the start with the setting on, and stays pending with it off', async (t) => {
  const install = classifierInstall()
  const backend = new TestBackend()
  const first = new FakeClassifier()
  first.stallOnRed.add(SAFE_SECOND_RED)
  const run = new Running(t)
  await run.use(await bootMediaDaemon({ backends: { test: backend }, nsfw: { install, runtime: first }, configure: (c) => blurInConfig(c, true) }))
  const g = await registerItem(run.daemon, nsfwImage('image-flagged.png'))
  const before = await finalVerdict({ daemon: run.daemon, events: run.events }, g)
  assert.equal(before.nsfw_verdict, 'flagged', 'precondition: G is flagged')
  const p = await runJob({ daemon: run.daemon, backend, events: run.events }, nsfwImage('image-safe-second.png'))
  await first.waitForFrame((frame) => frame.red === SAFE_SECOND_RED, 'P’s frame, stalled')

  const second = new FakeClassifier()
  await run.use(await restartMediaDaemon(run.daemon, { backends: { test: backend }, nsfw: { install, runtime: second } }))

  assert.deepEqual(await verdictRead(run.daemon, g), before, 'MGNB-C-010.2: G reads the same verdict, classifier version and judged time')
  const judgedAfterStart = await finalVerdict({ daemon: run.daemon, events: run.events }, p.mediaId)
  assert.equal(judgedAfterStart.nsfw_verdict, 'safe', 'MGNB-C-010.3: P is judged after the start without any request')

  await setBlur(run.daemon, false)
  const q = await registerItem(run.daemon, nsfwImage('image-safe.png'))
  const third = new FakeClassifier()
  await run.use(await restartMediaDaemon(run.daemon, { backends: { test: backend }, nsfw: { install, runtime: third } }))
  await new Promise((resolve) => setTimeout(resolve, QUIET_MS))

  assert.equal((await verdictRead(run.daemon, q)).nsfw_verdict, 'pending', 'MGNB-C-010.12: Q is still pending after the start')
  assert.deepEqual({ loads: third.loads.length, frames: third.frames.length }, { loads: 0, frames: 0 }, 'MGNB-C-010.12: no load and no frame for Q')
})

test('MGNB-C-010.4 flow:mgnb-upgrade-backlog items stored before this feature read pending after the upgrade, are judged newest first in the background while a new job runs and goes ahead of them', async (t) => {
  const contents = { flagged: nsfwImage('image-flagged.png'), safe: nsfwImage('image-safe.png') }
  const base = Date.now() - 30 * MINUTE_MS
  const old = Array.from({ length: 20 }, (_, n) => ({ content: n % 2 === 0 ? 'flagged' : 'safe', createdAt: base + n * MINUTE_MS }))
  const store = await preFeatureStore(contents, old, { blurOn: true })
  const controlBackend = new TestBackend()
  const control = await bootMediaDaemon({ backends: { test: controlBackend }, nsfw: { install: classifierInstall(), runtime: new FakeClassifier() } })
  const controlEvents = control.subscribe()
  await controlEvents.opened
  const controlStart = Date.now()
  await runJob({ daemon: control, backend: controlBackend, events: controlEvents }, nsfwImage('image-flagged-second.png'))
  const controlMs = Date.now() - controlStart
  await control.stop()

  const classifier = new FakeClassifier().hold()
  const backend = new TestBackend()
  const log = captureDaemonLog()
  t.after(() => log.restore())
  const run = new Running(t)
  await run.use(await bootOnDataDir(store.dataDir, { backends: { test: backend }, nsfw: { install: classifierInstall(), runtime: classifier } }))

  for (const id of store.ids) assert.equal((await verdictRead(run.daemon, id)).nsfw_verdict, 'pending', `old item ${id} reads pending right after the start`)
  await classifier.waitForFrame(() => true, 'the background judging started without a user action')
  const jobStart = Date.now()
  const job = await runJob({ daemon: run.daemon, backend, events: run.events }, nsfwImage('image-flagged-second.png'))
  const jobMs = Date.now() - jobStart
  classifier.open()
  for (const id of [...store.ids, job.mediaId]) await verdictNotice(run.events, id, 60_000)

  assert.ok(jobMs <= controlMs + 1000, `the job took ${jobMs} ms during the backlog, ${controlMs} ms on an empty store`)
  const order = verdictLines(log.entries).map((line) => line.mediaId)
  const newestFirst = [...store.ids].reverse()
  assert.deepEqual(order, [newestFirst[0], job.mediaId, ...newestFirst.slice(1)], 'one at a time, newest first, the job’s item right after the item running when it was stored')
  for (const [index, id] of store.ids.entries()) {
    assert.equal((await verdictRead(run.daemon, id)).nsfw_verdict, old[index].content === 'flagged' ? 'flagged' : 'safe', `old item ${index} reads as its content says`)
  }
})

test('MGNB-C-010.5 contract:mgnb-registered-item-judged with the setting on, items registered by a chat import are judged like generated items, each with one verdict line', async (t) => {
  const run = new Running(t)
  await run.use(await bootMediaDaemon({ backends: { test: new TestBackend() }, nsfw: { install: classifierInstall(), runtime: new FakeClassifier() } }))
  await setBlur(run.daemon, true)
  const log = captureDaemonLog()
  t.after(() => log.restore())
  const described = [
    { name: 'media/image-flagged.png', bytes: nsfwFixtureBytes('image-flagged.png'), prompt: 'flagged one' },
    { name: 'media/image-safe.png', bytes: nsfwFixtureBytes('image-safe.png'), prompt: 'safe one' },
  ]
  const archive = archiveOf(chatFileFor(described), described.map((d) => ({ name: d.name, data: d.bytes, method: 0 })))

  const gallery = GalleryClient.owner(run.daemon.origin)
  const chat = importedChatId(await gallery.importFile(archive, { contentType: 'application/zip' }), 'the chat import')
  const listed = (await gallery.listingPages({ chat })).flat()

  assert.equal(listed.length, 2, 'two items registered under the import')
  const byPrompt = new Map(listed.map((item) => [item.prompt, item.id]))
  for (const [prompt, expected] of [['flagged one', 'flagged'], ['safe one', 'safe']] as const) {
    const id = byPrompt.get(prompt)
    assert.ok(id, `an imported item with prompt ${prompt}`)
    const verdict = await finalVerdict({ daemon: run.daemon, events: run.events }, id)
    assert.deepEqual({ verdict: verdict.nsfw_verdict, version: verdict.nsfw_classifier_version }, { verdict: expected, version: FAKE_VERSION })
    assert.equal(verdictLinesOf(log.entries, id).length, 1, `one verdict log line for ${prompt}`)
  }
})
