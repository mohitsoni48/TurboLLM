// Download progress on the event channel, daemon half (checks.md flow:mgwf-download-progress,
// flow:mgwf-download-progress-remote; MGWF-C-108): `mgwf.download { mode, set: { state, received, total, percent },
// files: [{ downloadId, name, folderKind, state, received, total, bytesPerSec, failure }] }` at most once a second per
// file, a set percent that never goes down, and the same events for a remote-access subscriber as for a local one.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { ReceivedEvent } from '../../test/test-support/event-log'
import { IngressCaller } from '../../test/test-support/store-access'
import { fixtureManifest, manifestEntry } from './test-support/mgwf-spec'
import { ModelHost } from './test-support/model-host'
import { bootWorkflowWorld, type WorkflowWorld } from './test-support/workflow-world'

interface FileProgress {
  name: string
  received: number
  total: number
  bytesPerSec: number
}

const T2V_FILES = manifestEntry(fixtureManifest('manifest-v1.json'), 'text_to_video').models
const SET_TOTAL = T2V_FILES.reduce((sum, model) => sum + model.bytes, 0)

/** A media host whose text to video files are absent, the model host throttled so the set takes several seconds. */
async function downloadingWorld(t: TestContext): Promise<{ w: WorkflowWorld; host: ModelHost }> {
  const host = await new ModelHost().start()
  t.after(() => host.stop())
  host.throttleAll(512 * 1024)
  const w = await bootWorkflowWorld({ models: ['mgwf_base_xl.safetensors', 'mgwf_edit_xl.safetensors'] })
  t.after(() => w.stop())
  return { w, host }
}

async function acceptTextToVideo(w: WorkflowWorld): Promise<void> {
  const offer = await w.workflows.downloadOffer('text_to_video')
  assert.equal(offer.status, 200, `the offer answered ${offer.status} ${JSON.stringify(offer.body)}`)
  const accepted = await w.workflows.downloadAccept('text_to_video', offer.body.key)
  assert.equal(accepted.status < 300, true, `the accept answered ${accepted.status} ${JSON.stringify(accepted.body)}`)
}

const isSetEvent = (e: ReceivedEvent) => e.event === 'mgwf.download' && e.data.mode === 'text_to_video'
const setOf = (e: ReceivedEvent) => e.data.set as { state: string; received: number; total: number; percent: number }
const filesOf = (e: ReceivedEvent) => e.data.files as FileProgress[]

test('MGWF-C-023.1 during a download the events carry each file’s received and total bytes and speed and the set percent, at most once a second per file, the percent never going down', async (t) => {
  const { w } = await downloadingWorld(t)
  const events = w.subscribe()
  await events.opened
  await acceptTextToVideo(w)
  await events.waitFor((e) => isSetEvent(e) && setOf(e).state === 'done', 'the set done', 120_000)

  const progress = events.events.filter(isSetEvent)
  const percents = progress.map((e) => setOf(e).percent)
  assert.ok(new Set(percents).size >= 3, `the set percent changed at least three times: ${JSON.stringify(percents)}`)
  const drops = percents.filter((percent, i) => i > 0 && percent < percents[i - 1])
  assert.deepEqual(drops, [], `the percent never goes down: ${JSON.stringify(percents)}`)
  assert.equal(setOf(progress[progress.length - 1]).total, SET_TOTAL, 'the set total is the three files’ bytes')
  const running = progress.flatMap(filesOf).filter((file) => file.received > 0 && file.received < file.total)
  assert.ok(running.length > 0, 'some event shows a file part-way')
  assert.ok(running.some((file) => file.bytesPerSec > 0), 'a running file reports its speed')
  for (const model of T2V_FILES) {
    const arrivals = progress.filter((e) => filesOf(e).some((f) => f.name === model.name && f.received > 0 && f.received < f.total)).map((e) => e.at)
    const tooClose = arrivals.filter((at, i) => i > 0 && at - arrivals[i - 1] < 900)
    assert.deepEqual(tooClose, [], `${model.name}: progress events at most once a second`)
  }
})

test('MGWF-C-023.3 a remote browser’s subscriber receives the same download progress as the local one', async (t) => {
  const { w } = await downloadingWorld(t)
  const local = w.subscribe()
  await local.opened
  const remoteCaller = IngressCaller.open(w.daemon, ['media:generate', 'config:read', 'config:write'])
  t.after(() => remoteCaller.close())
  const remote = await remoteCaller.subscribe()
  t.after(() => remote.close())
  assert.equal(remote.status, 200, 'the remote credential subscribes to the event channel')
  await acceptTextToVideo(w)
  await local.waitFor((e) => isSetEvent(e) && setOf(e).state === 'done', 'the set done locally', 120_000)
  await remote.waitFor((e) => isSetEvent(e) && setOf(e).state === 'done', 'the set done remotely', 10_000)
  const sequence = (list: ReceivedEvent[]) => list.filter(isSetEvent).map((e) => ({ set: setOf(e).received, files: filesOf(e).map((f) => [f.name, f.received]) }))
  assert.ok(sequence(local.events).length > 2, 'the local subscriber saw the download progress')
  assert.deepEqual(sequence(remote.events), sequence(local.events), 'the remote subscriber saw the same progress events')
})
