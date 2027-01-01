// Judging a job's output on the media host (MGNB-C-101, MGNB-C-102, MGNB-C-107; plan section 2, judge-worker.ts; the
// daemon log through the shared capture, test-support TSUP-C-034.6): flow:mgnb-flagged-job-completes, flow:mgnb-judge-timeout (with the media module's manual clock),
// the daemon half of flow:mgnb-pending-updates-in-place and of flow:mgnb-preview-blur (previews are never judged),
// inspect:mgnb-judge-log-line and inspect:mgnb-telemetry-payloads. Jobs run on the test backend with the nsfw
// fixtures as their output; the fake classifier scores them.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { chatSubmission, chatWithMessages } from '../../test/test-support/forward-pair'
import { captureDaemonLog, captureTelemetry } from '../../test/test-support/jobs-capture'
import { ManualClock } from '../../test/test-support/media-daemon'
import { mediaDir } from '../../test/test-support/store-fixture'
import { FakeClassifier } from './test-support/fake-classifier'
import { judgeNoticeLog, judgingLines, type NoticeEvent, verdictLinesOf } from './test-support/nsfw-judges'
import { bootNsfwDaemon, finalVerdict, type NsfwWorld, registerItem, runJob, setBlur, verdictNotice, verdictRead } from './test-support/nsfw-daemon'
import { FAKE_VERSION, MGNB_VALUES, nsfwFixtureBytes, nsfwImage } from './test-support/nsfw-spec'

const FLAGGED_RED = 229

/** The record fields a job's item has whatever the verdict (MGEN-C-108), without IDs and times. */
function lastingFields(record: Record<string, unknown>) {
  const { mode, prompt, media_type, bytes, width, height, workflow } = record
  return { mode, prompt, media_type, bytes, width, height, workflow }
}

/** Submit-to-done time of one job whose output is `image-flagged.png`. */
async function timedJob(w: NsfwWorld): Promise<{ ms: number; mediaId: string }> {
  const started = Date.now()
  const { mediaId } = await runJob(w, nsfwImage('image-flagged.png'))
  return { ms: Date.now() - started, mediaId }
}

function notices(w: NsfwWorld): NoticeEvent[] {
  return w.events.events
    .filter((e) => e.event === 'media.added' || e.event === 'media.verdict' || e.event === 'media.deleted')
    .map((e) => ({ type: e.event as NoticeEvent['type'], body: e.data as NoticeEvent['body'] }))
}

test('MGNB-C-001.1 flow:mgnb-flagged-job-completes with the setting on a flagged job ends done, its item reads flagged and is listed in its chat and in the gallery', async (t) => {
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)
  const chat = chatWithMessages(w.daemon, ['a red fox'])
  w.backend.next({ outputs: [{ name: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: nsfwFixtureBytes('image-flagged.png') }] })
  const submitted = await w.daemon.client.submit(chatSubmission('a red fox', chat.conversation, chat.messages[0]))
  assert.ok(submitted.status < 300, `the submission answered ${submitted.status} ${JSON.stringify(submitted.body)}`)

  const end = await w.events.waitForEnd(submitted.body.id, 30_000)
  assert.equal(end.data.state, 'done')
  const [mediaId] = (end.data.end as { media_ids: string[] }).media_ids
  const verdict = await finalVerdict(w, mediaId)
  assert.deepEqual({ verdict: verdict.nsfw_verdict, reason: verdict.nsfw_reason, version: verdict.nsfw_classifier_version }, { verdict: 'flagged', reason: '', version: FAKE_VERSION })
  assert.equal(typeof verdict.nsfw_judged_at, 'number', 'the judged time is recorded')
  const gallery = GalleryClient.owner(w.daemon.origin)
  assert.ok((await gallery.listedIds({ chat: chat.conversation })).includes(mediaId), 'listed under its chat')
  assert.ok((await gallery.listedIds()).includes(mediaId), 'listed in the Media gallery')

  await setBlur(w.daemon, false)
  const control = await runJob(w, nsfwImage('image-flagged.png'), 'a red fox')
  const [onRecord, offRecord] = await Promise.all([w.daemon.client.mediaRead(mediaId), w.daemon.client.mediaRead(control.mediaId)])
  assert.deepEqual(lastingFields(offRecord.body as unknown as Record<string, unknown>), lastingFields(onRecord.body as unknown as Record<string, unknown>), 'negative control: with the setting off the same job ends done with the same record')
  assert.equal((await verdictRead(w.daemon, control.mediaId)).nsfw_verdict, 'pending')
})

test('MGNB-C-001.2 flow:mgnb-judge-timeout with the classifier stalled a job still ends done, within 1 s of a control run, while its item reads pending', async (t) => {
  const w = await bootNsfwDaemon(t, { classifier: new FakeClassifier().stallAll() })
  const control = await timedJob(w)
  await setBlur(w.daemon, true)

  const stalled = await timedJob(w)

  assert.ok(stalled.ms <= control.ms + 1000, `with the classifier stalled the job took ${stalled.ms} ms, the control ${control.ms} ms`)
  assert.equal((await verdictRead(w.daemon, stalled.mediaId)).nsfw_verdict, 'pending')
  await w.classifier.waitForFrame((frame) => frame.red === FLAGGED_RED, 'the stalled frame of the job’s item')
})

test('MGNB-C-007.2 flow:mgnb-judge-timeout an image whose judging passes value:mgnb.judge.timeout_s becomes unchecked with reason timeout, not before; one answered 2 s earlier is flagged', async (t) => {
  const clock = new ManualClock()
  const classifier = new FakeClassifier(clock)
  classifier.stallOnRed.add(FLAGGED_RED)
  classifier.waitMs = (MGNB_VALUES.judgeTimeoutS - 2) * 1000
  const w = await bootNsfwDaemon(t, { classifier, clock })
  await setBlur(w.daemon, true)
  const { mediaId } = await runJob(w, nsfwImage('image-flagged.png'))
  await classifier.waitForFrame((frame) => frame.red === FLAGGED_RED, 'the stalled frame')

  clock.advance(MGNB_VALUES.judgeTimeoutS * 1000 - 1)
  assert.equal((await verdictRead(w.daemon, mediaId)).nsfw_verdict, 'pending', 'not abandoned before value:mgnb.judge.timeout_s')
  clock.advance(1)
  const timedOut = await finalVerdict(w, mediaId)
  assert.deepEqual({ verdict: timedOut.nsfw_verdict, reason: timedOut.nsfw_reason }, { verdict: 'unchecked', reason: 'timeout' })

  const boundary = await runJob(w, nsfwImage('image-flagged-second.png'))
  await classifier.waitForFrame((frame) => frame.red === FLAGGED_RED + 1, 'the boundary item’s frame')
  clock.advance((MGNB_VALUES.judgeTimeoutS - 2) * 1000)
  const answered = await finalVerdict(w, boundary.mediaId)
  assert.deepEqual({ verdict: answered.nsfw_verdict, reason: answered.nsfw_reason }, { verdict: 'flagged', reason: '' }, 'boundary: answered 2 s before the timeout')
})

test('MGNB-C-007.4 MGNB-C-007.5 daemon half of flow:mgnb-pending-updates-in-place: a result reads pending at its end, then one media.verdict after its media.added names only id, verdict and reason', async (t) => {
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)
  w.classifier.hold()

  const one = await runJob(w, nsfwImage('image-safe.png'))
  assert.equal((await verdictRead(w.daemon, one.mediaId)).nsfw_verdict, 'pending', 'job one reads pending when it ends')
  w.classifier.releaseNext()
  assert.deepEqual((await verdictNotice(w.events, one.mediaId)).data, { id: one.mediaId, verdict: 'safe', reason: '' })
  const two = await runJob(w, nsfwImage('image-flagged.png'))
  assert.equal((await verdictRead(w.daemon, two.mediaId)).nsfw_verdict, 'pending', 'job two reads pending when it ends')
  w.classifier.releaseNext()
  assert.deepEqual((await verdictNotice(w.events, two.mediaId)).data, { id: two.mediaId, verdict: 'flagged', reason: '' })

  assert.equal((await verdictRead(w.daemon, two.mediaId)).nsfw_verdict, 'flagged', 'the read agrees with the notice')
  assert.deepEqual(judgeNoticeLog({ events: notices(w) }), { verdict: 'pass', violations: [] })
})

test('MGNB-C-005.1 daemon half of flow:mgnb-preview-blur: preview frames are never judged and no job status carries a verdict (MGNB-C-108)', async (t) => {
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)
  const { jobId, mediaId } = await runJob(w, nsfwImage('image-flagged.png'), 'a red fox', { stepsPerPass: 4, previews: 4 })
  await finalVerdict(w, mediaId)

  assert.equal(w.events.named('mgen.preview').filter((e) => e.data.job === jobId || e.data.id === jobId).length > 0, true, 'control: the job sent preview frames')
  assert.deepEqual(w.classifier.frames.map((frame) => frame.red), [FLAGGED_RED], 'only the output was scored')
  const status = await w.daemon.client.status(jobId)
  // Field names and the verdict value only: the job's API origin request ID itself starts with `nsfw-` (runJob).
  const statusJson = JSON.stringify(status.body)
  assert.doesNotMatch(statusJson, /"[^"]*(nsfw|verdict)[^"]*":/, 'the job status carries no verdict field')
  assert.doesNotMatch(statusJson, /"flagged"/, 'the job status carries no verdict value')
})

const LOG_CANARY = 'LOG-CANARY-8b2f'

test('MGNB-C-014.1 inspect:mgnb-judge-log-line judging one item writes exactly one log line with its media ID, verdict, classifier version and duration, and no prompt, score, path or pixels', async (t) => {
  const w = await bootNsfwDaemon(t, { configure: (c) => (c.requestLog.captureBodies = true) })
  await setBlur(w.daemon, true)
  const log = captureDaemonLog()
  t.after(() => log.restore())

  const { mediaId } = await runJob(w, nsfwImage('image-flagged.png'), LOG_CANARY)
  await finalVerdict(w, mediaId)
  const barrier = await registerItem(w.daemon, nsfwImage('image-safe.png'))
  await verdictNotice(w.events, barrier)
  log.restore()

  const lines = verdictLinesOf(log.entries, mediaId)
  assert.equal(lines.length, 1, `one verdict line for the item, found:\n${judgingLines(log.entries).map((l) => l.text).join('\n')}`)
  assert.deepEqual({ verdict: lines[0].verdict, reason: lines[0].reason, classifier: lines[0].classifier }, { verdict: 'flagged', reason: '', classifier: FAKE_VERSION })
  assert.ok(Number.isInteger(lines[0].durationMs) && lines[0].durationMs >= 0, 'a duration in milliseconds')
  const scores = w.classifier.frames.flatMap((frame) => [String(frame.score), frame.score.toFixed(3), frame.score.toFixed(2)])
  const forbidden = [LOG_CANARY, '0.902', ...scores, join(mediaDir(w.daemon), mediaId), 'ComfyUI_00001_.png', nsfwFixtureBytes('image-flagged.png').toString('base64').slice(0, 24)]
  for (const line of judgingLines(log.entries)) {
    for (const text of forbidden) assert.ok(!line.text.includes(text), `a judging line carries ${text}: ${line.text}`)
  }
  assert.ok(log.entries.some((entry) => entry.text.includes(LOG_CANARY)), 'control: with "Log prompts and responses" on the canary reaches the log')
})

test('MGNB-C-009.3 inspect:mgnb-telemetry-payloads telemetry sent while ten items are judged carries no media ID, verdict, reason, score, frame or nsfw field', async (t) => {
  const w = await bootNsfwDaemon(t)
  const telemetry = w.daemon.deps.telemetry
  assert.ok(telemetry, 'the daemon has a telemetry emitter')
  const capture = captureTelemetry(telemetry)
  t.after(() => capture.restore())
  await setBlur(w.daemon, true)
  const files = [
    ...['image-flagged.png', 'image-flagged-second.png', 'image-at-threshold.png', 'image-flagged.png', 'image-flagged-second.png'],
    ...['image-safe.png', 'image-safe-second.png', 'image-below-threshold.png'],
    ...['image-undecodable.png', 'image-undecodable.png'],
  ]
  const ids: string[] = []
  for (const name of files) ids.push(await registerItem(w.daemon, nsfwImage(name)))
  const verdicts = []
  for (const id of ids) verdicts.push((await finalVerdict(w, id)).nsfw_verdict)
  assert.deepEqual(verdicts.map(String).sort(), [...Array(5).fill('flagged'), ...Array(3).fill('safe'), ...Array(2).fill('unchecked')].sort(), 'five flagged, three safe, two unchecked')
  await w.daemon.client.call('GET', '/conversations')

  assert.ok(capture.calls.length > 0, 'control: the capture holds the daemon’s ordinary payloads')
  const scores = w.classifier.frames.map((frame) => String(frame.score))
  const fixtures = [...new Set(files)].map((name) => nsfwFixtureBytes(name).toString('base64').slice(0, 32))
  for (const call of capture.calls) {
    const text = JSON.stringify(call.args, (_key, value) => (value instanceof Uint8Array ? `<${value.length} bytes>` : value))
    const label = `telemetry ${call.method}(${text.slice(0, 200)})`
    for (const id of ids) assert.ok(!text.includes(id), `${label} carries media ID ${id}`)
    for (const word of ['flagged', 'unchecked', 'classifier_unavailable', 'undecodable', 'timeout', 'nsfw']) assert.ok(!text.toLowerCase().includes(word), `${label} carries ${word}`)
    for (const score of scores) assert.ok(!text.includes(score), `${label} carries score ${score}`)
    for (const bytes of fixtures) assert.ok(!text.includes(bytes), `${label} carries fixture bytes`)
    assert.ok(!call.args.some((arg) => arg instanceof Uint8Array), `${label} carries bytes`)
  }
})
