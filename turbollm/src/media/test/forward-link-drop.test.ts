// flow:mgen-forward-link-drop, flow:mgen-forward-retry-idempotent, flow:mgen-forward-media-host-offline,
// flow:mgen-forward-cancel and flow:mgen-forwarding-device-restart (checks.md), on the link-pair: a forwarded job
// survives the link dropping and the forwarding device restarting, a retried submission makes one host job, forwarded
// media name the host while it cannot be reached, and a cancel on F cancels the job on H, also when it has to wait for
// the link (MGEN-C-007.1, MGEN-C-007.2, MGEN-C-007.3, MGEN-C-008.1, MGEN-C-043.5, MGEN-C-061.1).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-timeout=180000 src/media/test/forward-link-drop.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { EventLog } from './test-support/event-log'
import { acceptedJobId, jobEnd, stageKey, unlessRefused } from './test-support/forward-jobs'
import { bootLinkPair, chatSubmission, chatWithMessages, HOST_MACHINE, type LinkPair } from './test-support/forward-pair'
import { until, withDeadline } from './test-support/forward-wait'
import { specStrings } from './test-support/vectors'

const STRINGS = specStrings()
const FORWARDED_JOBS = '/api/link/v1/media-generation/jobs'
const RECONNECT_DEADLINE_MS = 60_000

/** Submits one job on F with a chat origin on F, and returns F's job ID and the ID H's backend started it under. */
async function forwardOne(pair: LinkPair, prompt: string): Promise<{ job: string; hostJob: string }> {
  const chat = chatWithMessages(pair.forwarder, [prompt])
  const startedBefore = pair.hostBackend.accepted.length
  const job = acceptedJobId(await pair.forwarder.client.submit(chatSubmission(prompt, chat.conversation, chat.messages[0])), `forwarded "${prompt}"`)
  await withDeadline(pair.hostBackend.waitForAccepted(startedBefore + 1), `H to start forwarded "${prompt}"`)
  return { job, hostJob: pair.hostBackend.accepted[startedBefore].job.id }
}

function waitForStep(log: EventLog, jobId: string, step: number): Promise<unknown> {
  return log.waitFor((e) => e.event === 'mgen.job' && e.data.id === jobId && Number(e.data.step) >= step, `${jobId} at step ${step}`)
}

test('MGEN-C-007.1 cutting the link mid-render shows reconnecting on the forwarding device while the media host keeps rendering', async () => {
  const pair = await bootLinkPair()
  try {
    pair.hostBackend.next({ stepsPerPass: 10, holdBeforeStep: 3 })
    const onHost = pair.host.subscribe()
    const onPhone = pair.forwarder.subscribe()
    const { job, hostJob } = await forwardOne(pair, 'fox')
    await waitForStep(onPhone, job, 2)

    pair.proxy.cut()
    await onPhone.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && stageKey(e) === 'reconnecting', 'F to show reconnecting', 30_000)
    const shown = await pair.forwarder.client.status(job)
    assert.equal(shown.body.stage?.replace(/^mgen\.stage\./, ''), 'reconnecting', "F's status read shows reconnecting")
    assert.match(JSON.stringify(shown.body), new RegExp(HOST_MACHINE), "reconnecting names H's machine")

    pair.hostBackend.release(hostJob, 7)
    await waitForStep(onHost, hostJob, 6)
    const onHostNow = await pair.host.client.status(hostJob)
    assert.equal(onHostNow.body.state, 'rendering', 'H keeps rendering while the link is down')
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
})

test('MGEN-C-007.2 a forwarded job that finished while the link was down shows done with its media on the forwarding device after reconnect', async () => {
  const pair = await bootLinkPair()
  try {
    pair.hostBackend.next({ stepsPerPass: 10, holdBeforeStep: 3 })
    const onHost = pair.host.subscribe()
    const onPhone = pair.forwarder.subscribe()
    const { job, hostJob } = await forwardOne(pair, 'fox')
    await waitForStep(onPhone, job, 2)

    pair.proxy.cut()
    pair.hostBackend.release(hostJob)
    const hostEnd = jobEnd(await onHost.waitForEnd(hostJob))
    assert.equal(hostEnd.state, 'done', 'H finished the job while the link was down')
    assert.ok(hostEnd.mediaIds.length > 0, 'H recorded media for it')
    assert.notEqual((await pair.forwarder.client.status(job)).body.state, 'done', 'F cannot know yet')

    pair.proxy.restore()
    const phoneEnd = jobEnd(await onPhone.waitForEnd(job, RECONNECT_DEADLINE_MS))
    assert.equal(phoneEnd.state, 'done', 'F shows done after reconnect, on the stream it had open')
    assert.deepEqual(phoneEnd.mediaIds, hostEnd.mediaIds, 'with the media item IDs H recorded')
    const phoneFile = await pair.forwarder.client.mediaFile(hostEnd.mediaIds[0])
    const hostFile = await pair.host.client.mediaFile(hostEnd.mediaIds[0])
    assert.equal(phoneFile.status, 200, 'F reads the media')
    assert.ok(phoneFile.bytes.equals(hostFile.bytes), "F's read returns H's bytes")
  } finally {
    await pair.stop()
  }
})

test('MGEN-C-007.3 a forwarded submission retried after a dropped answer creates one job on the media host', async () => {
  const pair = await bootLinkPair()
  try {
    pair.hostBackend.next({ holdBeforeStep: 0 })
    pair.proxy.dropNextAnswer({ method: 'POST', path: FORWARDED_JOBS })
    const chat = chatWithMessages(pair.forwarder, ['fox'])
    const submitting = pair.forwarder.client.submit(chatSubmission('fox', chat.conversation, chat.messages[0]))
    const retried = pair.proxy.waitForRequests((r) => r.method === 'POST' && r.path === FORWARDED_JOBS, 2, 'F to retry the submission', RECONNECT_DEADLINE_MS)
    await unlessRefused(retried, submitting, 'the forwarded submission')
    const job = acceptedJobId(await submitting, 'the forwarded submission')

    const posts = pair.proxy.requestsTo(FORWARDED_JOBS, 'POST')
    assert.equal(posts[0].dropped, true, "H received the first submission and its answer was dropped")
    assert.ok(posts[0].requestKey, 'the submission carries a request key')
    assert.ok(posts.every((p) => p.requestKey === posts[0].requestKey), 'the retry carries the same request key')
    const forwarded = (await pair.host.client.queue()).body.jobs.filter((j) => j.record?.origin?.kind === 'forwarded')
    assert.equal(forwarded.length, 1, "H's queue grew by exactly one job")
    assert.equal((await pair.forwarder.client.status(job)).status, 200, "F's job reads")
  } finally {
    await pair.stop()
  }
})

test("MGEN-C-008.1 reading a forwarded media item with the link offline answers host_unreachable naming the machine, and reads after it returns", async () => {
  const pair = await bootLinkPair()
  try {
    const onPhone = pair.forwarder.subscribe()
    const { job, hostJob } = await forwardOne(pair, 'fox')
    const item = jobEnd(await onPhone.waitForEnd(job, 30_000)).mediaIds[0]
    assert.ok(item, 'the forwarded job made a media item')
    const hostItem = (await pair.host.client.status(hostJob)).body.media_ids[0]
    const hostBytes = (await pair.host.client.mediaFile(hostItem)).bytes

    pair.proxy.cut()
    const offline = await pair.forwarder.client.mediaRead(item)
    const expected = STRINGS['mgen.media.host_unreachable'].replace('{machine}', HOST_MACHINE)
    assert.match(JSON.stringify(offline.body), /host_unreachable/, `answered host_unreachable: ${JSON.stringify(offline.body)}`)
    assert.ok(JSON.stringify(offline.body).includes(expected), `with "${expected}"`)
    assert.notEqual((await pair.forwarder.client.mediaFile(item)).status, 200, 'no bytes while the host is unreachable')

    pair.proxy.restore()
    const back = await until(
      async () => {
        const file = await pair.forwarder.client.mediaFile(item)
        return file.status === 200 ? file : undefined
      },
      'the read to succeed after the link returns',
      RECONNECT_DEADLINE_MS,
    )
    assert.ok(back.bytes.equals(hostBytes), "the read returns H's bytes")
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
})

test('MGEN-C-043.5 cancelling a forwarded job on the forwarding device cancels it on the media host, also when the cancel waits for the link', async () => {
  const pair = await bootLinkPair()
  try {
    pair.hostBackend.next({ holdBeforeStep: 2 }).next({ holdBeforeStep: 2 })
    const onHost = pair.host.subscribe()
    const onPhone = pair.forwarder.subscribe()

    const first = await forwardOne(pair, 'first')
    await waitForStep(onHost, first.hostJob, 2)
    const cancelled = await pair.forwarder.client.cancel(first.job)
    assert.ok(cancelled.status < 300, `cancel on F answered ${cancelled.status}: ${JSON.stringify(cancelled.body)}`)
    assert.equal(jobEnd(await onHost.waitForEnd(first.hostJob)).state, 'cancelled', "H's job ends cancelled")
    assert.equal(pair.hostBackend.interrupts.filter((id) => id === first.hostJob).length, 1, "one interrupt of H's render")
    assert.equal(jobEnd(await onPhone.waitForEnd(first.job)).state, 'cancelled', 'F shows cancelled')

    const second = await forwardOne(pair, 'second')
    await waitForStep(onHost, second.hostJob, 2)
    pair.proxy.cut()
    await pair.forwarder.client.cancel(second.job)
    assert.equal((await pair.host.client.status(second.hostJob)).body.state, 'rendering', 'H still renders while the cancel cannot reach it')
    pair.proxy.restore()
    assert.equal(jobEnd(await onHost.waitForEnd(second.hostJob, RECONNECT_DEADLINE_MS)).state, 'cancelled', 'the cancel is delivered after reconnect')
    assert.equal(pair.hostBackend.interrupts.filter((id) => id === second.hostJob).length, 1, 'one interrupt for it')
    assert.equal(jobEnd(await onPhone.waitForEnd(second.job, RECONNECT_DEADLINE_MS)).state, 'cancelled', 'F shows cancelled')
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
})

test('MGEN-C-061.1 a forwarding device restarted mid-render shows the forwarded job rendering, then done with its media', async () => {
  const pair = await bootLinkPair()
  try {
    pair.hostBackend.next({ stepsPerPass: 10, holdBeforeStep: 3 })
    const onHost = pair.host.subscribe()
    const onPhone = pair.forwarder.subscribe()
    const { job, hostJob } = await forwardOne(pair, 'fox')
    await waitForStep(onPhone, job, 2)

    // close() of F stands in for the hard kill of the method.
    const restarted = await pair.restartForwarder()
    const read = await restarted.client.status(job)
    assert.equal(read.status, 200, `F's status read after the restart answered ${read.status}: ${JSON.stringify(read.body)}`)
    assert.equal(read.body.state, 'rendering', 'read from H, never interrupted')

    const afterRestart = restarted.subscribe()
    assert.equal(await afterRestart.opened, 200, "F's event channel after the restart")
    pair.hostBackend.release(hostJob)
    const hostEnd = jobEnd(await onHost.waitForEnd(hostJob))
    const phoneEnd = jobEnd(await afterRestart.waitForEnd(job, RECONNECT_DEADLINE_MS))
    assert.equal(phoneEnd.state, 'done')
    assert.deepEqual(phoneEnd.mediaIds, hostEnd.mediaIds, 'with the media item IDs H recorded')
    assert.ok(!afterRestart.forJob(job).some((e) => e.data.state === 'interrupted'), 'never interrupted')
  } finally {
    await pair.stop()
  }
})
