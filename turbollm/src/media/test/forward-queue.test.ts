// flow:mgen-forward-queue-order, flow:mgen-forward-events-mirror and flow:mgen-forward-swap-sides (checks.md), on the
// link-pair: a job submitted on the forwarding device F joins the media host H's queue in FIFO order behind H's own
// jobs and is refused queue_full on F when H's queue is full (MGEN-C-005.1, MGEN-C-022.2); F's subscriber sees the same
// stage, step, total, percent, position and preview values as H's (MGEN-C-005.2); H swaps its own chat model once for
// the forwarded job and F's chat model is never touched (MGEN-C-005.3, MGEN-C-005.4).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-timeout=180000 src/media/test/forward-queue.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReceivedEvent } from './test-support/event-log'
import { ChatModelProbe, chatModelOptions } from './test-support/forward-chat-model'
import { acceptedJobId, jobEnd, stageKey } from './test-support/forward-jobs'
import { bootLinkPair, chatSubmission, chatWithMessages, hostJobId } from './test-support/forward-pair'
import { withDeadline } from './test-support/forward-wait'
import { textToImage } from './test-support/media-daemon'
import { MGEN_VALUES, specStrings } from './test-support/vectors'

const STRINGS = specStrings()

test('MGEN-C-005.1 a job forwarded while the media host has its own jobs queued starts after them, and F is told 2 ahead', async () => {
  const pair = await bootLinkPair()
  try {
    const { host, forwarder, hostBackend } = pair
    hostBackend.next({ holdBeforeStep: 0 })
    const hostChat = chatWithMessages(host, ['first', 'second'])
    const own = [
      acceptedJobId(await host.client.submit(chatSubmission('host one', hostChat.conversation, hostChat.messages[0])), "H's running job"),
      acceptedJobId(await host.client.submit(chatSubmission('host two', hostChat.conversation, hostChat.messages[1])), "H's queued job"),
    ]
    await withDeadline(hostBackend.waitForAccepted(1), "H's first job to start")

    const phoneChat = chatWithMessages(forwarder, ['forwarded'])
    const answer = await forwarder.client.submit(chatSubmission('forwarded', phoneChat.conversation, phoneChat.messages[0]))
    acceptedJobId(answer, 'the forwarded submission')
    assert.equal(answer.body.state, 'queued')
    assert.equal(answer.body.jobs_ahead, 2, "F's answer counts H's running and queued jobs ahead of it")

    hostBackend.release(hostBackend.accepted[0].job.id)
    await withDeadline(hostBackend.waitForAccepted(3), 'H to start all three jobs')
    const order = hostBackend.accepted.map((a) => a.job.id)
    assert.deepEqual(order.slice(0, 2), own, "H's own jobs start first, in order")
    const forwarded = await host.client.status(order[2])
    assert.equal(forwarded.body.record?.origin?.kind, 'forwarded', 'the third job H started is the forwarded one')
  } finally {
    await pair.stop()
  }
})

test('MGEN-C-022.2 a forwarded submission to a full media host is refused queue_full on the forwarding device and changes nothing on H', async () => {
  const pair = await bootLinkPair()
  try {
    const { host, forwarder, hostBackend } = pair
    hostBackend.next({ holdBeforeStep: 0 })
    for (let i = 0; i < MGEN_VALUES.queueMaxJobs; i++) acceptedJobId(await host.client.submit(textToImage(`fill ${i}`)), `H's job ${i + 1}`)
    const before = await host.client.queue()
    assert.equal(before.body.jobs.length, MGEN_VALUES.queueMaxJobs, "H's queue is at its limit")

    const answer = await forwarder.client.submit(textToImage('too many'))
    assert.equal(answer.failure?.category, 'queue_full', `refused on F: ${answer.status} ${JSON.stringify(answer.body)}`)
    assert.equal(answer.failure?.reason, STRINGS['mgen.error.queue_full'])
    const after = await host.client.queue()
    assert.equal(after.body.jobs.length, before.body.jobs.length, "H's queue length is unchanged")
    const phoneQueue = await forwarder.client.queue()
    assert.equal(phoneQueue.status, 200, `F's queue snapshot answered ${phoneQueue.status}`)
    assert.equal(phoneQueue.body.jobs.length, 0, "F's own queue holds no job")
  } finally {
    await pair.stop()
  }
})

/** One job's progress values in order, consecutive repeats collapsed. */
function progressValues(events: readonly ReceivedEvent[]): string[] {
  const values: string[] = []
  for (const e of events) {
    const value = JSON.stringify([stageKey(e), e.data.step ?? null, e.data.total ?? null, e.data.percent ?? null, e.data.jobs_ahead ?? null])
    if (values.at(-1) !== value) values.push(value)
  }
  return values
}

function previewFrames(events: readonly ReceivedEvent[], jobId: string): string[] {
  return events.filter((e) => e.event === 'mgen.preview' && e.data.job === jobId).map((e) => String(e.data.data))
}

test('MGEN-C-005.2 the forwarding device receives the same stage, step, percent, position and preview events the media host sends', async () => {
  const pair = await bootLinkPair()
  try {
    const { host, forwarder, hostBackend } = pair
    hostBackend.next({ stepsPerPass: 10, passes: 2, previews: 2 })
    const onHost = host.subscribe()
    const onPhone = forwarder.subscribe()
    assert.equal(await onHost.opened, 200, "H's event channel")
    assert.equal(await onPhone.opened, 200, "F's event channel")

    const chat = chatWithMessages(forwarder, ['fox'])
    const job = acceptedJobId(await forwarder.client.submit(chatSubmission('fox', chat.conversation, chat.messages[0])), 'the forwarded submission')
    assert.equal(jobEnd(await onPhone.waitForEnd(job, 30_000)).state, 'done')
    const hostJob = hostJobId(pair, [])
    await onHost.waitForEnd(hostJob)

    assert.deepEqual(progressValues(onPhone.forJob(job)), progressValues(onHost.forJob(hostJob)), 'same values, same order')
    const hostFrames = new Set(previewFrames(onHost.events, hostJob))
    const phoneFrames = previewFrames(onPhone.events, job)
    assert.ok(phoneFrames.length > 0, 'F received preview frames')
    assert.ok(
      phoneFrames.every((frame) => hostFrames.has(frame)),
      'every preview frame F received is byte-identical to one H sent',
    )
  } finally {
    await pair.stop()
  }
})

test("MGEN-C-005.3 the forwarding device's loaded chat model stays loaded throughout a forwarded job", async (t) => {
  const pair = await bootLinkPair()
  try {
    const phoneModel = chatModelOptions('phone-chat', 4096)
    ChatModelProbe.attach(t, pair.host.deps.manager, chatModelOptions('host-chat', 12_288))
    const phone = ChatModelProbe.attach(t, pair.forwarder.deps.manager, phoneModel)
    const events = pair.forwarder.subscribe()
    const chat = chatWithMessages(pair.forwarder, ['fox'])
    const job = acceptedJobId(await pair.forwarder.client.submit(chatSubmission('fox', chat.conversation, chat.messages[0])), 'the forwarded submission')
    assert.equal(jobEnd(await events.waitForEnd(job, 30_000)).state, 'done')

    assert.deepEqual(phone.events, [], "F's engine log has no unload and no load during the job")
    assert.equal(phone.current(), phoneModel, "F's model is still loaded with its own options")
  } finally {
    await pair.stop()
  }
})

test('MGEN-C-005.4 the media host unloads its chat model before the forwarded render and loads the same model with the same options after', async (t) => {
  const pair = await bootLinkPair()
  try {
    const hostModel = chatModelOptions('host-chat', 12_288)
    const renderedSteps = () => pair.hostBackend.emitted.filter((e) => e.type === 'progress').length
    const host = ChatModelProbe.attach(t, pair.host.deps.manager, hostModel, renderedSteps)
    ChatModelProbe.attach(t, pair.forwarder.deps.manager, chatModelOptions('phone-chat', 4096))
    const events = pair.forwarder.subscribe()
    const chat = chatWithMessages(pair.forwarder, ['fox'])
    const job = acceptedJobId(await pair.forwarder.client.submit(chatSubmission('fox', chat.conversation, chat.messages[0])), 'the forwarded submission')
    assert.equal(jobEnd(await events.waitForEnd(job, 30_000)).state, 'done')
    await host.waitForLoads(1)

    assert.equal(host.unloads().length, 1, "one unload on H's engine")
    assert.equal(host.unloads()[0].renderedSteps, 0, 'the unload comes before the first render step')
    assert.equal(host.loads().length, 1, "one load on H's engine")
    assert.equal(host.loads()[0].model, 'host-chat', 'the same model comes back')
    assert.deepEqual(host.loads()[0].extraArgs, hostModel.extraArgs, 'with the same load options')
    assert.ok(host.unloads()[0].at <= host.loads()[0].at, 'unload, then load')
  } finally {
    await pair.stop()
  }
})
