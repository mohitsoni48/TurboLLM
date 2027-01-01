// "Blur NSFW results" on the daemon (MGNB-C-106; plan section 3, config.ts and settings-schema.ts, and section 5.1/5.2):
// flow:mgnb-setting-default, the daemon half of flow:mgnb-setting-live-toggle and flow:mgnb-web-tabs (a change is
// pushed to every subscriber as `mgnb.state` and read back in the media generation status),
// contract:mgnb-setting-write-capability and flow:mgnb-setting-survives-restart. The screens' half is the web target's.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../../../test-support/tmp'
import type { EventLog, ReceivedEvent } from '../../test/test-support/event-log'
import { bootOnDataDir, restartMediaDaemon } from '../../test/test-support/forward-restart'
import { bootMediaDaemon, type MediaDaemon } from '../../test/test-support/media-daemon'
import { IngressCaller } from '../../test/test-support/store-access'
import { TestBackend } from '../../test/test-support/test-backend'
import { classifierInstall, FakeClassifier } from './test-support/fake-classifier'
import { bootNsfwDaemon, finalVerdict, nsfwStatus, readBlurSetting, registerItem, setBlur, verdictRead } from './test-support/nsfw-daemon'
import { MGNB_VALUES, nsfwImage } from './test-support/nsfw-spec'

const PUSH_DEADLINE_MS = 2000

function stateEvents(events: EventLog): ReceivedEvent[] {
  return events.named('mgnb.state')
}

/** The `mgnb.state` notice carrying `blur` that arrives after the first `after` events of `events`. */
function blurPushed(events: EventLog, blur: boolean, after: number, what: string): Promise<ReceivedEvent> {
  return events.waitFor((e) => e.event === 'mgnb.state' && e.data.blur === blur && events.events.indexOf(e) >= after, what, PUSH_DEADLINE_MS)
}

test('MGNB-C-002.1 flow:mgnb-setting-default on a fresh install the setting reads off, the status says blur off and the classifier is not loaded', async (t) => {
  const classifier = new FakeClassifier()
  const daemon = await bootOnDataDir(tmpDir('mgnb-fresh-'), { nsfw: { install: classifierInstall(), runtime: classifier } })
  t.after(() => daemon.stop())

  assert.equal(await readBlurSetting(daemon), MGNB_VALUES.settingDefault, 'the settings read reports value:mgnb.setting.default')
  const status = await nsfwStatus(daemon)
  assert.deepEqual({ blur: status.blur, state: status.classifier.state }, { blur: false, state: 'off' })
  assert.deepEqual(classifier.loads, [], 'the fake classifier was loaded')
})

test('MGNB-C-002.1 a mediaGeneration config block written before this feature (no blurNsfw key) reads the setting as off', async (t) => {
  const daemon = await bootMediaDaemon({ backends: { test: new TestBackend() }, nsfw: { install: classifierInstall(), runtime: new FakeClassifier() } })
  t.after(() => daemon.stop())

  assert.equal(await readBlurSetting(daemon), false)
})

test('MGNB-C-002.2 MGNB-C-002.3 MGNB-C-002.7 daemon half of flow:mgnb-setting-live-toggle: each change is pushed to every open subscriber as mgnb.state while verdicts stay as they are', async (t) => {
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)
  const flagged = await registerItem(w.daemon, nsfwImage('image-flagged.png'))
  const flaggedBefore = await finalVerdict(w, flagged)
  assert.equal(flaggedBefore.nsfw_verdict, 'flagged', 'precondition: F is flagged')
  await setBlur(w.daemon, false)
  const neverJudged = await registerItem(w.daemon, nsfwImage('image-safe-second.png'))
  w.classifier.hold()
  const tabOne = w.daemon.subscribe()
  const tabTwo = w.daemon.subscribe()
  await Promise.all([tabOne.opened, tabTwo.opened])
  const marks = [tabOne.events.length, tabTwo.events.length]

  await setBlur(w.daemon, true)

  await Promise.all([blurPushed(tabOne, true, marks[0], 'mgnb.state blur on in tab one'), blurPushed(tabTwo, true, marks[1], 'mgnb.state blur on in tab two')])
  assert.equal((await nsfwStatus(w.daemon)).blur, true, 'the status read says blur on')
  assert.equal((await verdictRead(w.daemon, neverJudged)).nsfw_verdict, 'pending', 'MGNB-C-002.7: N is still pending when the change is pushed')
  assert.ok(w.classifier.framesOfRed(26).every((frame) => frame.end === null), "MGNB-C-002.7: N's frame is not finished")

  const offMarks = [tabOne.events.length, tabTwo.events.length]
  await setBlur(w.daemon, false)

  await Promise.all([blurPushed(tabOne, false, offMarks[0], 'mgnb.state blur off in tab one'), blurPushed(tabTwo, false, offMarks[1], 'mgnb.state blur off in tab two')])
  assert.equal((await nsfwStatus(w.daemon)).blur, false)
  assert.deepEqual(await verdictRead(w.daemon, flagged), flaggedBefore, "toggling never changes F's verdict")
  w.classifier.open()
})

test('MGNB-C-002.4 contract:mgnb-setting-write-capability a remote credential without config:write is refused the change, nothing is pushed, and a config:write credential is accepted', async (t) => {
  const w = await bootNsfwDaemon(t)
  const mark = w.events.events.length

  const reader = IngressCaller.open(w.daemon, ['config:read'])
  let refused: Awaited<ReturnType<IngressCaller['call']>>
  try {
    refused = await reader.call('PATCH', '/api/v1/settings', { mediaGeneration: { blurNsfw: true } })
  } finally {
    reader.close()
  }

  assert.equal(refused.status, 403, `the write without config:write answered ${refused.status} ${JSON.stringify(refused.body)}`)
  assert.equal(await readBlurSetting(w.daemon), false, 'the setting is unchanged')
  const writer = IngressCaller.open(w.daemon, ['config:read', 'config:write'])
  try {
    const accepted = await writer.call('PATCH', '/api/v1/settings', { mediaGeneration: { blurNsfw: true } })
    assert.equal(accepted.status, 200, `control: the config:write credential answered ${accepted.status} ${JSON.stringify(accepted.body)}`)
  } finally {
    writer.close()
  }
  await blurPushed(w.events, true, mark, 'the control write pushed mgnb.state')
  const pushedOn = stateEvents(w.events).filter((e) => e.data.blur === true)
  assert.equal(pushedOn.length, 1, 'only the accepted write pushed a change')
  assert.equal(await readBlurSetting(w.daemon), true)
})

test('MGNB-C-002.5 flow:mgnb-setting-survives-restart the setting reads the same after a stop and start, and is on disk when the write answers', async (t) => {
  const install = classifierInstall()
  const first = await bootMediaDaemon({ backends: { test: new TestBackend() }, nsfw: { install, runtime: new FakeClassifier() } })
  const running: { daemon: MediaDaemon } = { daemon: first }
  t.after(() => running.daemon.stop())

  await setBlur(first, true)
  const onDisk = JSON.parse(readFileSync(join(first.dataDir, 'config.json'), 'utf8')) as { mediaGeneration: Record<string, unknown> }
  assert.equal(onDisk.mediaGeneration.blurNsfw, true, 'written to config.json before the write answered, so a hard kill keeps it')
  running.daemon = await restartMediaDaemon(first, { backends: { test: new TestBackend() }, nsfw: { install, runtime: new FakeClassifier() } })
  assert.equal(await readBlurSetting(running.daemon), true, 'on after the restart')

  await setBlur(running.daemon, false)
  running.daemon = await restartMediaDaemon(running.daemon, { backends: { test: new TestBackend() }, nsfw: { install, runtime: new FakeClassifier() } })
  assert.equal(await readBlurSetting(running.daemon), false, 'off after the restart')
})

test('MGNB-W-001.1 daemon half of flow:mgnb-web-tabs: turning the setting on from a remote browser pushes mgnb.state to a local subscriber within 2 s', async (t) => {
  const w = await bootNsfwDaemon(t)
  const localTab = w.daemon.subscribe()
  await localTab.opened
  const mark = localTab.events.length
  const remote = IngressCaller.open(w.daemon, ['config:read', 'config:write', 'media:generate'])
  try {
    const answer = await remote.call('PATCH', '/api/v1/settings', { mediaGeneration: { blurNsfw: true } })
    assert.equal(answer.status, 200, `the remote write answered ${answer.status} ${JSON.stringify(answer.body)}`)
  } finally {
    remote.close()
  }

  const pushed = await blurPushed(localTab, true, mark, 'mgnb.state blur on in the local tab')

  assert.equal(typeof pushed.data.classifier, 'object', 'the notice carries the classifier state with the setting')
})
