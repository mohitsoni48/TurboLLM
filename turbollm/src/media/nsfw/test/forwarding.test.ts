// NSFW judging across Turbo Link (MGNB-C-102, MGNB-C-106; plan section 2, forwarded-verdicts.ts, judging-wants.ts,
// http/judge-routes.ts and nsfw-state-board.ts; SF-5 accepted: the judge request is a lease per link identity,
// `POST /api/link/v1/media-generation/nsfw/judge { items?, wanted }`, held in memory and sent again when the link
// returns). On the link-pair: H the desktop media host with the fake classifier, F the forwarding device booted with
// its Android configuration and a fake classifier of its own that must never be loaded. contract:mgnb-verdict-once,
// flow:mgnb-forward-verdict, flow:mgnb-forward-judge-request and flow:mgnb-classifier-state-forwarding; F's screens are
// the web target's half.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=180000 src/media/nsfw/test/forwarding.test.ts
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { CallResult } from '../../test/test-support/contract-client'
import type { EventLog } from '../../test/test-support/event-log'
import { acceptedJobId } from '../../test/test-support/forward-jobs'
import { bootLinkPair, chatSubmission, chatWithMessages, HOST_MACHINE, type LinkPair } from '../../test/test-support/forward-pair'
import { until } from '../../test/test-support/forward-wait'
import { captureDaemonLog } from '../../test/test-support/jobs-capture'
import type { MediaDaemon } from '../../test/test-support/media-daemon'
import { classifierInstall, FakeClassifier } from './test-support/fake-classifier'
import { judgeNoticeLog, type NoticeEvent, verdictLinesOf } from './test-support/nsfw-judges'
import { blurInConfig, nsfwStatus, readBlurSetting, registerItem, setBlur, verdictNotice, verdictRead } from './test-support/nsfw-daemon'
import { FAKE_VERSION, nsfwFixtureBytes, nsfwImage } from './test-support/nsfw-spec'

const JUDGE = '/media-generation/nsfw/judge'
const FLAGGED_RED = 229
const FLAGGED_SECOND_RED = 230
/** A bounded wait for something that must not happen (a run, a judging); every other wait counts an effect. */
const QUIET_MS = 1500
const LINK_STATE_DEADLINE_MS = 10_000
const PASS = { verdict: 'pass', violations: [] }

interface NsfwPair {
  pair: LinkPair
  hostClassifier: FakeClassifier
  forwarderClassifier: FakeClassifier
  /** Subscribers opened on F and H before anything was made. */
  onForwarder: EventLog
  onHost: EventLog
}

async function bootNsfwPair(t: TestContext, settings: { host: boolean; forwarder: boolean }): Promise<NsfwPair> {
  const hostClassifier = new FakeClassifier()
  const forwarderClassifier = new FakeClassifier()
  const pair = await bootLinkPair({
    hostNsfw: { install: classifierInstall(), runtime: hostClassifier },
    forwarderNsfw: { install: classifierInstall(), runtime: forwarderClassifier },
    configureHost: (c) => blurInConfig(c, settings.host),
    configureForwarder: (c) => blurInConfig(c, settings.forwarder),
  })
  t.after(() => pair.stop())
  const onForwarder = pair.forwarder.subscribe()
  const onHost = pair.host.subscribe()
  await Promise.all([onForwarder.opened, onHost.opened])
  return { pair, hostClassifier, forwarderClassifier, onForwarder, onHost }
}

/** Submits a job on F whose output on H is the fixture `output`, runs it to its end and answers F's media item ID. */
async function forwardedItem(p: NsfwPair, output: string): Promise<string> {
  p.pair.hostBackend.next({ outputs: [{ name: 'out.png', declaredType: 'image/png', bytes: nsfwFixtureBytes(output) }] })
  const chat = chatWithMessages(p.pair.forwarder, [output])
  const job = acceptedJobId(await p.pair.forwarder.client.submit(chatSubmission(output, chat.conversation, chat.messages[0])), `the forwarded job of ${output}`)
  const end = await p.onForwarder.waitForEnd(job, 30_000)
  assert.equal(end.data.state, 'done', `the forwarded job ended ${JSON.stringify(end.data)}`)
  const [mediaId] = (end.data.end as { media_ids: string[] }).media_ids
  return mediaId
}

/** Submits a job of H's own whose output is `output`, runs it to its end and answers H's media item ID. */
async function hostOwnItem(p: NsfwPair, output: string): Promise<string> {
  p.pair.hostBackend.next({ outputs: [{ name: 'out.png', declaredType: 'image/png', bytes: nsfwFixtureBytes(output) }] })
  const chat = chatWithMessages(p.pair.host, [output])
  const job = acceptedJobId(await p.pair.host.client.submit(chatSubmission(output, chat.conversation, chat.messages[0])), `H's own job of ${output}`)
  const end = await p.onHost.waitForEnd(job, 30_000)
  assert.equal(end.data.state, 'done')
  return (end.data.end as { media_ids: string[] }).media_ids[0]
}

function judgeRequest(pair: LinkPair, items: string[]): Promise<CallResult> {
  return pair.hostAsLink.call('POST', JUDGE, { items, wanted: true })
}

function notices(events: EventLog): NoticeEvent[] {
  return events.events
    .filter((e) => e.event === 'media.added' || e.event === 'media.verdict' || e.event === 'media.deleted')
    .map((e) => ({ type: e.event as NoticeEvent['type'], body: e.data as NoticeEvent['body'] }))
}

function quiet(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, QUIET_MS))
}

test('MGNB-C-011.1 MGNB-C-011.2 flow:mgnb-forward-verdict a forwarded item pending on the host takes the host’s verdict on the forwarding device without a reload, with the host’s classifier version and judged time, and F loads no classifier', async (t) => {
  const p = await bootNsfwPair(t, { host: true, forwarder: true })
  p.hostClassifier.hold()

  const item = await forwardedItem(p, 'image-flagged.png')
  assert.equal((await verdictRead(p.pair.forwarder, item)).nsfw_verdict, 'pending', 'pending on F while H judges')
  p.hostClassifier.open()
  const notice = await verdictNotice(p.onForwarder, item)

  assert.deepEqual(notice.data, { id: item, verdict: 'flagged', reason: '' }, 'MGNB-C-011.2: F republishes the verdict to its own clients')
  const [onForwarder, onHost] = await Promise.all([verdictRead(p.pair.forwarder, item), verdictRead(p.pair.host, item)])
  assert.deepEqual(onForwarder, onHost, 'MGNB-C-011.1: F reads the host’s verdict fields')
  assert.deepEqual({ verdict: onForwarder.nsfw_verdict, version: onForwarder.nsfw_classifier_version }, { verdict: 'flagged', version: FAKE_VERSION })
  assert.deepEqual(p.forwarderClassifier.loads, [], 'F loads no classifier')
  assert.deepEqual(judgeNoticeLog({ events: notices(p.onForwarder) }), PASS, 'nj-008 on F’s subscriber')
})

test('MGNB-C-010.1 contract:mgnb-verdict-once a second judge request for a judged item, and turning F’s setting off and on, change nothing: one run, one write, one media.verdict', async (t) => {
  const p = await bootNsfwPair(t, { host: false, forwarder: true })
  const log = captureDaemonLog()
  t.after(() => log.restore())
  const item = await forwardedItem(p, 'image-flagged.png')
  await verdictNotice(p.onHost, item, 30_000)
  const first = await verdictRead(p.pair.host, item)
  assert.equal(first.nsfw_verdict, 'flagged', 'precondition: I was judged flagged on H')

  const answers = [await judgeRequest(p.pair, [item]), await judgeRequest(p.pair, [item])]
  const judgePath = `/api/link/v1${JUDGE}`
  const judgesBefore = p.pair.proxy.requestsTo(judgePath).length
  await setBlur(p.pair.forwarder, false)
  await setBlur(p.pair.forwarder, true)
  await p.pair.proxy.waitForRequests((r) => r.path === judgePath, judgesBefore + 2, 'F withdrawing and sending its lease again')
  const barrier = await forwardedItem(p, 'image-safe.png')
  await verdictNotice(p.onHost, barrier, 30_000)
  await quiet()

  assert.deepEqual(answers.map((a) => a.status), [202, 202], `both judge requests are accepted: ${JSON.stringify(answers.map((a) => a.body))}`)
  assert.equal(p.hostClassifier.framesOfRed(FLAGGED_RED).length, 1, 'no second run for I')
  assert.deepEqual(await verdictRead(p.pair.host, item), first, 'verdict, reason, classifier version and judged time unchanged')
  assert.equal(p.onHost.named('media.verdict').filter((e) => e.data.id === item).length, 1, 'exactly one media.verdict for I on H')
  assert.deepEqual(judgeNoticeLog({ events: notices(p.onHost) }), PASS, 'nj-004')
  assert.equal(verdictLinesOf(log.entries, item).length, 1, 'wj-009: one verdict write for I')
})

test('MGNB-C-011.3 flow:mgnb-forward-judge-request with F’s setting on and H’s off, a new forwarded item is judged on H while H’s own new item stays pending', async (t) => {
  const p = await bootNsfwPair(t, { host: false, forwarder: true })

  const forwarded = await forwardedItem(p, 'image-flagged.png')
  await verdictNotice(p.onForwarder, forwarded, 30_000)
  const own = await hostOwnItem(p, 'image-flagged-second.png')
  await quiet()

  assert.equal((await verdictRead(p.pair.host, forwarded)).nsfw_verdict, 'flagged', 'the forwarded item is judged on H')
  assert.equal((await verdictRead(p.pair.host, own)).nsfw_verdict, 'pending', 'H’s own item stays pending')
  assert.deepEqual(p.hostClassifier.framesOfRed(FLAGGED_SECOND_RED), [], 'no run for H’s own item')
  assert.equal(await readBlurSetting(p.pair.host), false, 'H’s own setting is still off')
})

test('MGNB-C-011.4 flow:mgnb-forward-judge-request turning F’s setting on while H is unreachable leaves its items pending, and they are judged once the link returns, one run each even with the request sent twice', async (t) => {
  const p = await bootNsfwPair(t, { host: false, forwarder: false })
  const items = [await forwardedItem(p, 'image-flagged.png'), await forwardedItem(p, 'image-flagged-second.png')]
  p.pair.proxy.cut()

  await setBlur(p.pair.forwarder, true)
  await quiet()
  for (const item of items) assert.equal((await verdictRead(p.pair.host, item)).nsfw_verdict, 'pending', `${item} still pending on H while F cannot reach it`)
  assert.equal(p.hostClassifier.frames.length, 0, 'nothing judged while the link is cut')
  p.pair.proxy.restore()
  for (const item of items) await verdictNotice(p.onForwarder, item, 30_000)
  const repeated = await Promise.all([judgeRequest(p.pair, items), judgeRequest(p.pair, items)])
  await quiet()

  assert.deepEqual(repeated.map((answer) => answer.status), [202, 202], 'the same request sent twice is accepted twice')

  for (const item of items) assert.equal((await verdictRead(p.pair.forwarder, item)).nsfw_verdict, 'flagged', `${item} shows H’s verdict on F`)
  assert.deepEqual([p.hostClassifier.framesOfRed(FLAGGED_RED).length, p.hostClassifier.framesOfRed(FLAGGED_SECOND_RED).length], [1, 1], 'one run per item')
  assert.deepEqual(p.forwarderClassifier.loads, [], 'F judges nothing itself')
})

async function stateOn(daemon: MediaDaemon): Promise<Record<string, unknown>> {
  return (await nsfwStatus(daemon)).classifier
}

test('MGNB-C-012.5 MGNB-C-012.6 flow:mgnb-classifier-state-forwarding F reads H’s classifier state and count naming H, unreachable naming H while the link is cut, H’s state again after it returns, and F’s own setting never changes H’s', async (t) => {
  const p = await bootNsfwPair(t, { host: true, forwarder: true })
  p.hostClassifier.hold()
  for (let n = 0; n < 200; n++) await registerItem(p.pair.host, nsfwImage('image-safe.png'))
  const onHost = await until(async () => {
    const state = await stateOn(p.pair.host)
    return state.state === 'checking' && state.count === 200 ? state : undefined
  }, 'H checking its backlog of 200', LINK_STATE_DEADLINE_MS)

  const seen = await until(async () => {
    const state = await stateOn(p.pair.forwarder)
    return state.state === onHost.state && state.count === onHost.count ? state : undefined
  }, 'F showing H’s state', LINK_STATE_DEADLINE_MS)
  assert.deepEqual({ machine: seen.machine, forwarded: seen.forwarded }, { machine: HOST_MACHINE, forwarded: true }, 'MGNB-C-012.5: F names the media host')
  await setBlur(p.pair.forwarder, false)
  assert.equal(await readBlurSetting(p.pair.host), true, 'MGNB-C-012.5: F’s own setting does not change H’s')
  await setBlur(p.pair.forwarder, true)

  p.pair.proxy.cut()
  const unreachable = await until(async () => {
    const state = await stateOn(p.pair.forwarder)
    return state.state === 'unreachable' ? state : undefined
  }, 'F reading unreachable', LINK_STATE_DEADLINE_MS)
  assert.equal(unreachable.machine, HOST_MACHINE, 'MGNB-C-012.6: unreachable names the machine')
  assert.ok(p.onForwarder.events.some((e) => e.event === 'mgnb.state' && (e.data.classifier as { state?: string } | undefined)?.state === 'unreachable'), 'the change was pushed to F’s clients')

  p.pair.proxy.restore()
  const back = await until(async () => {
    const state = await stateOn(p.pair.forwarder)
    return state.state === 'checking' ? state : undefined
  }, 'F reading H’s state again', LINK_STATE_DEADLINE_MS)
  assert.deepEqual({ count: back.count, machine: back.machine }, { count: (await stateOn(p.pair.host)).count, machine: HOST_MACHINE })
  p.hostClassifier.open()
})
