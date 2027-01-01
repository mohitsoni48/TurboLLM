// flow:mgch-tool-several-calls (MGCH-C-004.1, .2, .4, with the queue_full boundary) and contract:mgch-tool-refusals
// (MGCH-C-005.1, MGCH-C-005.2 API half): several generate calls in one reply each make a job in call order and the
// model hears back once all have ended; refusals come from the parent's checks and limit only.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MGEN_VALUES } from '../../../media/test/test-support/vectors'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { chatText } from './test-support/chat-vectors'
import {
  FEATURE_DEADLINE_MS,
  fillQueue,
  GENERATE_IMAGE,
  GENERATE_VIDEO,
  generationParts,
  jobRecord,
  messageOf,
  partJob,
  sendToolTurn,
  structuredResult,
  turnMeta,
  videoRender,
} from './test-support/tool-flow'

test('MGCH-C-004.1 two generate calls in one reply create two jobs accepted in call order, and the reply holds their parts in that order', async (t) => {
  const criterion = 'MGCH-C-004.1'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  rig.backend.next({}).next(videoRender())
  const chat = await rig.conversation()
  rig.script.next({ call: GENERATE_IMAGE, args: { prompt: 'one' }, id: 'call_one' }, { call: GENERATE_VIDEO, args: { prompt: 'two' }, id: 'call_two' })
  rig.script.next({ text: 'both done' })
  const turn = rig.send(chat, { content: 'two things' })
  const { assistantMessageId } = await turnMeta(turn)
  const one = await partJob(turn, criterion, 0)
  const two = await partJob(turn, criterion, 1)
  await rig.ended(one)
  await rig.ended(two)
  await turn.finished()

  assert.deepEqual(rig.backend.accepted.map((a) => a.job.id), [one, two], `${criterion}: the backend accepted the jobs in call order`)
  const [recordOne, recordTwo] = [await jobRecord(rig, one), await jobRecord(rig, two)]
  assert.deepEqual([recordOne.requested.prompt, recordTwo.requested.prompt], ['one', 'two'], `${criterion}: job prompts in call order`)
  assert.ok((recordOne.timestamps.queued ?? 0) <= (recordTwo.timestamps.queued ?? 0), `${criterion}: queued one then two`)
  const parts = await generationParts(rig, chat, assistantMessageId, criterion)
  assert.deepEqual(parts.map((p) => p.jobId), [one, two], `${criterion}: the reply's parts are in call order`)
})

test('MGCH-C-004.2 with two calls in one reply the model is asked again only after the later of the two jobs ended', async (t) => {
  const criterion = 'MGCH-C-004.2'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  rig.backend.next({}).next(videoRender({ holdBeforeStep: 0 }))
  const chat = await rig.conversation()
  rig.script.next({ call: GENERATE_IMAGE, args: { prompt: 'one' }, id: 'call_one' }, { call: GENERATE_VIDEO, args: { prompt: 'two' }, id: 'call_two' })
  rig.script.next({ text: 'both done' })
  const turn = rig.send(chat, { content: 'two things' })
  const one = await partJob(turn, criterion, 0)
  const two = await partJob(turn, criterion, 1)
  await rig.ended(one)
  await rig.jobEvent(two, (data) => data.state === 'rendering', 'rendering', FEATURE_DEADLINE_MS)
  assert.equal(rig.script.requests.length, 1, `${criterion}: no model request between the two end events`)

  rig.backend.release(two)
  await rig.ended(two)
  await rig.script.waitForRequests(2)
  const endedAt = Math.max(...(await Promise.all([one, two].map(async (id) => {
    const record = await jobRecord(rig, id)
    return record.timestamps[record.state] ?? Number.POSITIVE_INFINITY
  }))))
  assert.ok(rig.script.requests[1].at >= endedAt, `${criterion}: the model's next request (${rig.script.requests[1].at}) came after the later end (${endedAt})`)
  await turn.finished()
})

const SIX_CALLS = Array.from({ length: 6 }, (_, i) => ({ call: GENERATE_IMAGE, args: { prompt: `fox ${i + 1}` }, id: `call_six_${i + 1}` }))

test('MGCH-C-004.4 six generate_image calls in one reply create six jobs and six parts, and no tool result is a refusal', async (t) => {
  const criterion = 'MGCH-C-004.4'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  rig.script.next(...SIX_CALLS)
  rig.script.next({ text: 'six done' })
  const turn = rig.send(chat, { content: 'six things' })
  const jobs: string[] = []
  for (let i = 0; i < SIX_CALLS.length; i++) jobs.push(await partJob(turn, criterion, i))
  for (const jobId of jobs) await rig.ended(jobId)
  await turn.finished()

  assert.equal(new Set(jobs).size, 6, `${criterion}: six distinct jobs`)
  assert.equal(rig.backend.accepted.length, 6, `${criterion}: the backend accepted six jobs`)
  const statuses = SIX_CALLS.map((call) => structuredResult(rig, call.id, criterion).status)
  assert.deepEqual(statuses, Array(6).fill('done'), `${criterion}: every call's result is done, none refused`)
})

test('MGCH-C-004.4 boundary: with the queue one below its limit, the first of six calls is accepted and the other five are refused queue_full', async (t) => {
  const criterion = 'MGCH-C-004.4 boundary'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  await fillQueue(rig, MGEN_VALUES.queueMaxJobs - 1)
  const chat = await rig.conversation()
  rig.script.next(...SIX_CALLS)
  rig.script.next({ text: 'one of six' })
  const turn = rig.send(chat, { content: 'six things' })
  const first = await partJob(turn, criterion, 0)
  assert.equal((await rig.jobIds()).length, MGEN_VALUES.queueMaxJobs, `${criterion}: the queue is full with the first call's job`)
  // The first call's job waits behind the held fillers; cancelling it lets the parked turn go on.
  await rig.client.cancel(first)
  await turn.finished()

  assert.equal(turn.named('part_added').length, 1, `${criterion}: only the first call made a part`)
  for (const call of SIX_CALLS.slice(1)) {
    const result = structuredResult(rig, call.id, criterion)
    assert.deepEqual({ status: result.status, category: result.category }, { status: 'refused', category: 'queue_full' }, `${criterion}: ${call.id} refused by the parent's limit`)
  }
})

test('MGCH-C-005.1 a generate_image call with steps 0 is refused invalid_input naming steps, and the queue is unchanged', async (t) => {
  const criterion = 'MGCH-C-005.1'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  const before = await rig.jobIds()
  const callId = 'call_steps_0'
  const turn = await sendToolTurn(rig, chat, 'fox', { call: GENERATE_IMAGE, args: { prompt: 'fox', steps: 0 }, id: callId }).finished()

  const result = structuredResult(rig, callId, criterion)
  assert.equal(result.status, 'refused', `${criterion}: status`)
  assert.equal(result.category, 'invalid_input', `${criterion}: category`)
  assert.deepEqual(result.fields, ['steps'], `${criterion}: the refusal names steps`)
  const fieldText = chatText('mgen.error.field_invalid', { field: 'steps' }).split('{rule}')[0]
  assert.ok(String(result.reason).startsWith(fieldText), `${criterion}: the reason is mgen.error.field_invalid for steps: ${String(result.reason)}`)
  assert.deepEqual(await rig.jobIds(), before, `${criterion}: the queue is unchanged`)
  assert.equal(turn.named('part_added').length, 0, `${criterion}: no generation part for a refused call`)
})

test('MGCH-C-005.1 boundary: steps 1 and steps 150 are each accepted as a job', async (t) => {
  const criterion = 'MGCH-C-005.1 boundary'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  for (const steps of [1, 150]) {
    const turn = sendToolTurn(rig, chat, 'fox', { call: GENERATE_IMAGE, args: { prompt: 'fox', steps }, id: `call_steps_${steps}` })
    const jobId = await partJob(turn, `${criterion} steps ${steps}`)
    assert.equal((await jobRecord(rig, jobId)).requested.steps, steps, `${criterion}: requested steps ${steps}`)
    await rig.ended(jobId)
    await turn.finished()
  }
})

test('MGCH-C-005.2 with the queue full a generate call is refused queue_full: the model gets the parent reason, no job is created, the stored call is failed', async (t) => {
  const criterion = 'MGCH-C-005.2'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const fillers = await fillQueue(rig, MGEN_VALUES.queueMaxJobs)
  const chat = await rig.conversation()
  const callId = 'call_queue_full'
  const turn = await sendToolTurn(rig, chat, 'fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: callId }).finished()
  const { assistantMessageId } = await turnMeta(turn)

  const reason = chatText('mgen.error.queue_full')
  const result = structuredResult(rig, callId, criterion)
  assert.deepEqual({ status: result.status, category: result.category, reason: result.reason }, { status: 'refused', category: 'queue_full', reason }, `${criterion}: the model's result`)
  assert.deepEqual((await rig.jobIds()).sort(), [...fillers].sort(), `${criterion}: no job was created`)
  const stored = (await messageOf(rig, chat, assistantMessageId)).toolCalls?.find((call) => call.id === callId)
  assert.ok(stored, `${criterion}: the reply stores the call`)
  assert.ok(String(stored.error ?? '').includes(reason), `${criterion}: the stored call is failed with the queue_full reason: ${JSON.stringify(stored)}`)
})
