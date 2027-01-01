// flow:mgch-stop-tool-generation (API half: MGCH-C-007.1, .2), the tool half of flow:mgch-setup-card (MGCH-C-040.3)
// and flow:mgch-tool-reply-wait (daemon half: MGCH-C-056.1, .2): Stop on a reply parked on its job, a generate call
// with no backend set up, and a parked reply whose job ends while the chat model is swapped out.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { chatText } from './test-support/chat-vectors'
import {
  engineGenerating,
  FEATURE_DEADLINE_MS,
  GENERATE_IMAGE,
  generationParts,
  messageOf,
  partAdded,
  partJob,
  sendToolTurn,
  structuredResult,
  turnMeta,
} from './test-support/tool-flow'

/** Long enough for a resumed turn to have sent its next engine request (it is sent at once after the job's end). */
const NO_REQUEST_WINDOW_MS = 1_500

async function stoppedWhileRendering(rig: ChatMediaRig, criterion: string) {
  rig.backend.next({ holdBeforeStep: 5 })
  const chat = await rig.conversation()
  const turn = sendToolTurn(rig, chat, 'fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_stopped', after: 'after' })
  const { assistantMessageId } = await turnMeta(turn)
  const jobId = await partJob(turn, criterion)
  await rig.jobEvent(jobId, (data) => data.step === 4, 'step 4', FEATURE_DEADLINE_MS)
  const stop = await rig.stopTurn(chat)
  assert.equal(stop.body.stopped, true, `${criterion}: Stop found the parked turn`)
  const end = await rig.ended(jobId)
  await turn.finished()
  return { chat, assistantMessageId, jobId, end, turn }
}

test('MGCH-C-007.1 Stop on a reply parked on its generate job cancels the job', async (t) => {
  const criterion = 'MGCH-C-007.1'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const { jobId, end } = await stoppedWhileRendering(rig, criterion)
  assert.equal(end.data.state, 'cancelled', `${criterion}: the job ends cancelled`)
  assert.equal((await rig.client.status(jobId)).body.state, 'cancelled', `${criterion}: the job reads cancelled`)
})

test('MGCH-C-007.2 after Stop on a parked tool reply the model gets no further request and the reply holds no text after the part', async (t) => {
  const criterion = 'MGCH-C-007.2'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const { chat, assistantMessageId, end } = await stoppedWhileRendering(rig, criterion)
  assert.equal(end.data.state, 'cancelled', `${criterion}: precondition, the job ended cancelled`)
  // Observation window after the positive checkpoint (the job's end and the turn's end): no resumed request comes.
  await delay(NO_REQUEST_WINDOW_MS)
  assert.equal(rig.script.requests.length, 1, `${criterion}: no model request after Stop`)
  const reply = await messageOf(rig, chat, assistantMessageId)
  assert.ok(!reply.content.includes('after'), `${criterion}: the reply holds no text the model would have written`)
  const parts = reply.parts ?? []
  const generationAt = parts.findIndex((p) => p.type === 'generation' || p.type === 'image')
  assert.ok(generationAt >= 0, `${criterion}: the reply keeps its generation part`)
  assert.deepEqual(parts.slice(generationAt + 1).filter((p) => p.type === 'text'), [], `${criterion}: no text after the part`)
})

test('MGCH-C-040.3 a generate call with no ComfyUI address puts a not_configured setup part in the reply and gives the model refused not_configured', async (t) => {
  const criterion = 'MGCH-C-040.3'
  const rig = await ChatMediaRig.boot(t, { criterion, backend: 'comfyui', comfyUrl: '', autoAllow: true })
  const chat = await rig.conversation()
  const callId = 'call_unconfigured'
  const turn = sendToolTurn(rig, chat, 'draw a fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: callId })
  const { assistantMessageId } = await turnMeta(turn)
  const { jobId, frame } = await partAdded(turn, criterion)
  await turn.finished()

  const reason = chatText('mgen.error.not_configured')
  assert.equal(jobId, null, `${criterion}: the setup part has no job`)
  const refusal = frame.data.refusal as { category?: string; reason?: string } | undefined
  assert.deepEqual({ category: refusal?.category, reason: refusal?.reason }, { category: 'not_configured', reason }, `${criterion}: the part_added frame carries the refusal`)
  const parts = await generationParts(rig, chat, assistantMessageId, criterion)
  assert.equal(parts.length, 1, `${criterion}: one part in the reply`)
  assert.equal(parts[0].refusal?.category, 'not_configured', `${criterion}: the stored part holds the not_configured refusal`)
  const result = structuredResult(rig, callId, criterion)
  assert.deepEqual({ status: result.status, category: result.category, reason: result.reason }, { status: 'refused', category: 'not_configured', reason }, `${criterion}: the model's result`)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: no job exists`)
})

test('MGCH-C-056.1 a parked tool reply whose job ends while two more jobs run reads waiting with 2 left, then continues after the model reloads', async (t) => {
  const criterion = 'MGCH-C-056.1'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true, sharesGpu: true })
  rig.backend.next({ holdBeforeStep: 0 })
  const chat = await rig.conversation()
  const turn = sendToolTurn(rig, chat, 'fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_swapped', after: 'after' })
  const own = await partJob(turn, criterion)
  // The swap was not delayed by the parked turn: the job renders with the chat model unloaded.
  await rig.jobEvent(own, (data) => data.state === 'rendering', 'rendering', FEATURE_DEADLINE_MS)
  await rig.waitModelUnloaded()
  assert.equal(await engineGenerating(rig), false, `${criterion}: the parked turn holds no engine request`)
  const others = [await rig.submitJob('other chat 1', { holdBeforeStep: 0 }), await rig.submitJob('other chat 2', { holdBeforeStep: 0 })]

  rig.backend.release(own)
  await rig.ended(own)
  const waiting = await turn.waitForEvent('waiting', FEATURE_DEADLINE_MS)
  assert.equal(waiting.data.count, 2, `${criterion}: the reply waits with 2 jobs left: ${JSON.stringify(waiting.data)}`)
  assert.equal(rig.script.requests.length, 1, `${criterion}: no model request while the model is swapped out`)

  for (const [i, other] of others.entries()) {
    await rig.waitForAccepted(i + 2)
    rig.backend.release(other)
    await rig.ended(other)
  }
  await rig.waitModelLoaded()
  await turn.finished()
  assert.equal(rig.script.requests.length, 2, `${criterion}: the reply resumed with one model request after the reload`)
  assert.match(turn.replyText(), /after$/, `${criterion}: the reply continues with "after"`)
})

test('MGCH-C-056.2 a parked tool reply whose job was the only one reads waiting reloading the model until it is loaded, then continues', async (t) => {
  const criterion = 'MGCH-C-056.2'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true, sharesGpu: true })
  rig.backend.next({ holdBeforeStep: 0 })
  const chat = await rig.conversation()
  const turn = sendToolTurn(rig, chat, 'fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_reload', after: 'after' })
  const own = await partJob(turn, criterion)
  await rig.jobEvent(own, (data) => data.state === 'rendering', 'rendering', FEATURE_DEADLINE_MS)
  await rig.waitModelUnloaded()

  rig.engineControl({ holdLoads: true })
  rig.backend.release(own)
  await rig.ended(own)
  const waiting = await turn.waitFor((f) => f.event === 'waiting' && f.data.reloading === true, 'waiting reloading', FEATURE_DEADLINE_MS)
  assert.equal(waiting.data.model, rig.modelName, `${criterion}: the reply names the model being loaded again`)
  assert.equal(rig.script.requests.length, 1, `${criterion}: no model request while the model loads`)

  rig.engineControl({ holdLoads: false })
  await rig.waitModelLoaded()
  await turn.finished()
  assert.equal(rig.script.requests.length, 2, `${criterion}: the reply resumed with one model request`)
  assert.match(turn.replyText(), /after$/, `${criterion}: the reply continues with "after"`)
})
