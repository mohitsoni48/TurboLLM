// flow:mgen-remote-browser-parity (checks.md), daemon half: a client connected through remote access with a credential
// granting `media:generate` receives the same job events and previews as a local one and reads the same media bytes,
// all through the daemon. The browser half (MGEN-W-003.1, net-capture of the page) is the web UI's test.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReceivedEvent } from './test-support/event-log'
import { textToImage } from './test-support/media-daemon'
import { IngressCaller } from './test-support/store-access'
import { bootStoreWorld } from './test-support/store-world'

const MEDIA = ['media:generate']

/** The stage, step and state sequence of one job's events, as a subscriber received them. */
function jobSequence(events: ReceivedEvent[]): unknown[] {
  return events.map((e) => ({ state: e.data.state, stage: e.data.stage, step: e.data.step, total: e.data.total }))
}

test('MGEN-C-072.1 a remote client receives stage, step and preview events for a running job, the same sequence as a local one', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-072.1')
  const remote = IngressCaller.open(w.daemon, MEDIA)
  t.after(() => remote.close())
  const remoteEvents = await remote.subscribe()
  t.after(() => remoteEvents.close())
  assert.equal(remoteEvents.status, 200, 'the remote client subscribes to the event channel')
  w.backend.next({ stepsPerPass: 4, previews: 2 })
  const submitted = await w.daemon.client.submit(textToImage('a shared fox'))
  assert.equal(submitted.status < 300, true, `the submission answered ${submitted.status}`)
  const jobId = submitted.body.id
  await w.events.waitForEnd(jobId)
  await remoteEvents.waitFor((e) => e.event === 'mgen.job' && e.data.id === jobId && e.data.end != null, 'the remote end event')

  const remoteJob = remoteEvents.forJob(jobId)
  assert.ok(remoteJob.some((e) => e.data.stage === 'rendering'), 'the remote client received the rendering stage')
  assert.ok(remoteJob.some((e) => typeof e.data.step === 'number' && (e.data.step as number) > 0), 'the remote client received step events')
  assert.ok(remoteEvents.forJob(jobId, 'mgen.preview').length > 0, 'the remote client received a preview')
  assert.deepEqual(jobSequence(remoteJob), jobSequence(w.events.forJob(jobId)), 'the remote sequence equals the local one')
})

test('MGEN-C-072.2 a remote client’s media read returns bytes identical to a local read', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-072.2')
  const remote = IngressCaller.open(w.daemon, [...MEDIA, 'models:use'])
  t.after(() => remote.close())
  const reply = w.fixture.answer(await w.fixture.chat('C1'))
  const job = await w.fixture.generate(w.events, textToImage('a shared fox', { origin: { kind: 'chat', ...reply } }))
  const local = await w.daemon.client.mediaFile(job.mediaIds[0])
  const remoteRead = await remote.mediaFile(job.mediaIds[0])
  assert.equal(local.status, 200, `the local read answered ${local.status}`)
  assert.deepEqual([remoteRead.status, remoteRead.type], [200, local.type], 'the remote read succeeds with the same type')
  assert.ok(remoteRead.bytes.equals(local.bytes), 'the remote read returns identical bytes')
})
