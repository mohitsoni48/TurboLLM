// flow:mgch-tool-job-lifecycle (MGCH-C-003.1, .2, .3), contract:mgch-tool-result (MGCH-C-003.4, .5, .6) and the tool
// half of contract:mgch-reply-parts (MGCH-C-021.1): an allowed generate call becomes one job owned by the assistant
// message, a generation part appears while the job is queued, the turn is parked until the job ends, and the model
// then receives the structured tool result built from the parent's job record.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import {
  engineGenerating,
  FEATURE_DEADLINE_MS,
  GENERATE_IMAGE,
  generationParts,
  jobMediaIds,
  jobRecord,
  messageOf,
  partAdded,
  partJob,
  sendToolTurn,
  structuredResult,
  turnMeta,
} from './test-support/tool-flow'

test('MGCH-C-003.1 an allowed generate_image call creates one job whose origin is the assistant message that holds the call', async (t) => {
  const criterion = 'MGCH-C-003.1'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  const callId = 'call_origin'
  const turn = sendToolTurn(rig, chat, 'draw a fox', { before: 'Here:', call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: callId, after: 'Done.' })
  const { assistantMessageId } = await turnMeta(turn)
  const jobId = await partJob(turn, criterion)
  await rig.ended(jobId)
  await turn.finished()

  const record = await jobRecord(rig, jobId)
  assert.deepEqual(record.origin, { kind: 'chat', conversation: chat, message: assistantMessageId }, `${criterion}: the job's origin is the reply holding the call`)
  assert.equal(record.request_key, `chat:${chat}:${assistantMessageId}:${callId}`, `${criterion}: the request key names the chat, the reply and the call (SF-25)`)
  assert.equal(rig.backend.accepted.length, 1, `${criterion}: exactly one job for the call`)
  const reply = await messageOf(rig, chat, assistantMessageId)
  assert.ok(reply.toolCalls?.some((call) => call.id === callId), `${criterion}: the origin message holds the call ${callId}`)
})

test('MGCH-C-003.2 the reply holds the generation part after "Here:" while its job is still queued behind another job', async (t) => {
  const criterion = 'MGCH-C-003.2'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const ahead = await rig.submitJob('ahead of the call', { holdBeforeStep: 0 })
  const chat = await rig.conversation()
  const turn = sendToolTurn(rig, chat, 'draw a fox', { before: 'Here:', call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_queued', after: 'Done.' })
  const { assistantMessageId } = await turnMeta(turn)
  const { jobId, frame } = await partAdded(turn, criterion)
  assert.ok(jobId, `${criterion}: part_added carries the job ID`)
  assert.equal(frame.data.origin, 'tool', `${criterion}: the part's origin is the tool call`)
  const textFrame = turn.named('delta').find((f) => String(f.data.delta).includes('Here:'))
  assert.ok(textFrame && turn.frames.indexOf(textFrame) < turn.frames.indexOf(frame), `${criterion}: the part comes after "Here:" in the stream`)

  assert.equal((await rig.client.status(jobId)).body.state, 'queued', `${criterion}: the job is still queued`)
  const parts = await generationParts(rig, chat, assistantMessageId, criterion)
  assert.deepEqual(parts.map((p) => ({ jobId: p.jobId, origin: p.origin, kind: p.kind })), [{ jobId, origin: 'tool', kind: 'owning' }], `${criterion}: the stored reply holds one owning part for the job`)
  const view = (await messageOf(rig, chat, assistantMessageId)).parts ?? []
  assert.deepEqual(
    view.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: p.type, jobId: p.jobId })),
    [{ type: 'text', text: 'Here:' }, { type: 'generation', jobId }],
    `${criterion}: the reply's parts are "Here:" then the generation part`,
  )

  rig.backend.release(ahead)
  await rig.ended(jobId)
  await turn.finished()
})

test('MGCH-C-003.3 the model receives its next request only after the job ended, and no engine request is in flight while the job runs', async (t) => {
  const criterion = 'MGCH-C-003.3'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  rig.backend.next({ holdBeforeStep: 0 })
  const chat = await rig.conversation()
  const turn = sendToolTurn(rig, chat, 'draw a fox', { before: 'Here:', call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_parked', after: 'Done.' })
  const jobId = await partJob(turn, criterion)
  await rig.jobEvent(jobId, (data) => data.state === 'rendering', 'rendering', FEATURE_DEADLINE_MS)

  assert.equal(rig.script.requests.length, 1, `${criterion}: no second model request while the job runs`)
  assert.equal(await engineGenerating(rig), false, `${criterion}: the engine holds no request for the parked turn while the job runs`)

  rig.backend.release(jobId)
  await rig.ended(jobId)
  await rig.script.waitForRequests(2)
  const record = await jobRecord(rig, jobId)
  const endedAt = record.timestamps[record.state]
  assert.ok(typeof endedAt === 'number', `${criterion}: the job record has its end time`)
  assert.ok(rig.script.requests[1].at >= endedAt, `${criterion}: the second model request (${rig.script.requests[1].at}) arrived after the job ended (${endedAt})`)
  await turn.finished()
  assert.match(turn.replyText(), /Done\.$/, `${criterion}: the reply continues with the model's next output`)
})

test('MGCH-C-003.4 a done job gives the model status done, the job ID, its media items with type and size, the resolved seed, steps, size and workflow, and that the user sees it', async (t) => {
  const criterion = 'MGCH-C-003.4'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  const callId = 'call_done'
  const turn = sendToolTurn(rig, chat, 'fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: callId })
  const jobId = await partJob(turn, criterion)
  await rig.ended(jobId)
  await turn.finished()

  const record = await jobRecord(rig, jobId)
  const mediaIds = await jobMediaIds(rig, jobId)
  assert.equal(mediaIds.length, 1, `${criterion}: precondition, the job stored one media item`)
  const media = (await rig.client.mediaRead(mediaIds[0])).body
  const result = structuredResult(rig, callId, criterion)
  assert.equal(result.status, 'done', `${criterion}: status`)
  assert.equal(result.job_id, jobId, `${criterion}: job_id`)
  assert.deepEqual(result.media_items, [{ id: mediaIds[0], type: 'image', width: media.width, height: media.height }], `${criterion}: media_items`)
  assert.equal(result.seed, record.resolved.seed, `${criterion}: the resolved seed of the record (the call gave none)`)
  assert.equal(result.steps, record.resolved.steps, `${criterion}: steps`)
  assert.deepEqual(result.size, { width: record.resolved.width, height: record.resolved.height }, `${criterion}: size`)
  assert.deepEqual(result.workflow, record.workflow, `${criterion}: workflow`)
  assert.equal(result.shown_to_user, true, `${criterion}: says the user already sees the media`)
})

test('MGCH-C-003.5 a failed job gives the model status failed with category backend_failed and the parent reason including "out of memory"', async (t) => {
  const criterion = 'MGCH-C-003.5'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  rig.backend.next({ failure: 'out of memory' })
  const chat = await rig.conversation()
  const callId = 'call_failed'
  const turn = sendToolTurn(rig, chat, 'fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: callId })
  const jobId = await partJob(turn, criterion)
  await rig.ended(jobId)
  await turn.finished()

  const record = await jobRecord(rig, jobId)
  const result = structuredResult(rig, callId, criterion)
  assert.equal(result.status, 'failed', `${criterion}: status`)
  assert.equal(result.job_id, jobId, `${criterion}: job_id`)
  assert.equal(result.category, 'backend_failed', `${criterion}: category`)
  assert.equal(result.reason, record.reason, `${criterion}: the parent's reason`)
  assert.match(String(result.reason), /out of memory/, `${criterion}: the reason includes the backend's message`)
})

test('MGCH-C-003.6 a job cancelled through the parent gives the model status cancelled by the user, and the reply continues with its next output', async (t) => {
  const criterion = 'MGCH-C-003.6'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  rig.backend.next({ holdBeforeStep: 3 })
  const chat = await rig.conversation()
  const callId = 'call_cancelled'
  const turn = sendToolTurn(rig, chat, 'fox', { before: 'Here:', call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: callId, after: 'Cancelled, then.' })
  const jobId = await partJob(turn, criterion)
  await rig.jobEvent(jobId, (data) => data.step === 2, 'step 2', FEATURE_DEADLINE_MS)
  const cancel = await rig.client.cancel(jobId)
  assert.equal(cancel.status, 200, `${criterion}: cancel answered ${cancel.status} ${JSON.stringify(cancel.body)}`)
  await rig.ended(jobId)
  await turn.finished()

  const result = structuredResult(rig, callId, criterion)
  assert.deepEqual({ status: result.status, job_id: result.job_id, cancelled_by: result.cancelled_by }, { status: 'cancelled', job_id: jobId, cancelled_by: 'user' }, `${criterion}: the cancelled result`)
  assert.equal(rig.script.requests.length, 2, `${criterion}: the model was asked once more after the cancel`)
  assert.match(turn.replyText(), /Cancelled, then\.$/, `${criterion}: the reply continues with the model's next output`)
})

test('MGCH-C-021.1 a model reply that writes text, calls generate_image and writes more reads as text, image, text in that order', async (t) => {
  const criterion = 'MGCH-C-021.1'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  const turn = sendToolTurn(rig, chat, 'fox', { before: 'Here you go.', call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_parts', after: 'Want another?' })
  const { assistantMessageId } = await turnMeta(turn)
  const jobId = await partJob(turn, criterion)
  await rig.ended(jobId)
  await turn.finished()

  const [mediaId] = await jobMediaIds(rig, jobId)
  const parts = (await messageOf(rig, chat, assistantMessageId)).parts
  assert.ok(Array.isArray(parts), `${criterion}: the reply has a parts view`)
  assert.deepEqual(
    parts.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: p.type, mediaId: p.mediaId })),
    [
      { type: 'text', text: 'Here you go.' },
      { type: 'image', mediaId },
      { type: 'text', text: 'Want another?' },
    ],
    `${criterion}: parts in reply order`,
  )
})
