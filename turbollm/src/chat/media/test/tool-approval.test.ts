// flow:mgch-tool-approval (API half: MGCH-C-002.2, MGCH-C-002.3) and flow:mgch-tool-approval-shortcuts
// (MGCH-C-002.4, .5, .6): generate calls go through the existing approval gate and its shortcuts, and a job exists only
// once a call is allowed. The approval is answered through the approve route the web bar calls.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import {
  answerApproval,
  approvalAsked,
  askedForApproval,
  DENIED_RESULT,
  FEATURE_DEADLINE_MS,
  GENERATE_IMAGE,
  GENERATE_VIDEO,
  partJob,
  sendToolTurn,
  videoRender,
} from './test-support/tool-flow'

/** Long enough that a job submitted before the approval would have reached the backend (it is accepted at once). */
const NO_JOB_WINDOW_MS = 2_000

const HARBOUR = 'a slow pan across a misty harbour at dawn with fishing boats'

test('MGCH-C-002.2 while a generate call waits for approval the queue holds no job and the backend received nothing; Allow then submits exactly one job', async (t) => {
  const criterion = 'MGCH-C-002.2'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const chat = await rig.conversation()
  rig.backend.next(videoRender())
  const callId = 'call_harbour'
  const turn = sendToolTurn(rig, chat, 'animate it', { call: GENERATE_VIDEO, args: { prompt: HARBOUR }, id: callId })
  await approvalAsked(turn, callId)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: the queue holds no job while the approval is pending`)
  // Observation window after the positive checkpoint (the approval frame): nothing is submitted while it waits.
  await delay(NO_JOB_WINDOW_MS)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: the queue still holds no job`)
  assert.equal(rig.backend.accepted.length, 0, `${criterion}: the backend received nothing before Allow`)

  await answerApproval(rig, chat, callId, GENERATE_VIDEO, 'allow')
  const jobId = await partJob(turn, criterion)
  await rig.waitForAccepted(1, FEATURE_DEADLINE_MS)
  assert.equal(rig.backend.accepted.length, 1, `${criterion}: exactly one job after Allow`)
  assert.equal(rig.backend.accepted[0].job.id, jobId, `${criterion}: the accepted job is the call's`)
  await turn.finished()
})

test('MGCH-C-002.3 Deny on an offered generate call creates no job and the model receives the existing denied result for that call', async (t) => {
  const criterion = 'MGCH-C-002.3'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const chat = await rig.conversation()
  const callId = 'call_deny_fox'
  const turn = sendToolTurn(rig, chat, 'now a fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: callId })
  await approvalAsked(turn, callId)
  assert.ok(rig.script.offered(0).includes(GENERATE_IMAGE), `${criterion}: precondition, generate_image was offered to the model [${rig.script.offered(0).join(', ')}]`)

  await answerApproval(rig, chat, callId, GENERATE_IMAGE, 'deny')
  await turn.finished()
  assert.equal(rig.script.toolResultFor(callId), DENIED_RESULT, `${criterion}: the model's next request carries the existing denied result`)
  assert.deepEqual(await rig.jobIds(), [], `${criterion}: no job after Deny`)
  assert.equal(rig.backend.accepted.length, 0, `${criterion}: the backend received nothing after Deny`)
  assert.equal(turn.named('part_added').length, 0, `${criterion}: no generation part after Deny`)
})

test('MGCH-C-002.4 after Allow for this chat the next generate_image call in that chat runs with no approval, while another chat still asks', async (t) => {
  const criterion = 'MGCH-C-002.4'
  const rig = await ChatMediaRig.boot(t, { criterion })
  const a = await rig.conversation()
  const first = sendToolTurn(rig, a, 'image', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_a1' })
  await approvalAsked(first, 'call_a1')
  await answerApproval(rig, a, 'call_a1', GENERATE_IMAGE, 'allow_chat')
  await rig.ended(await partJob(first, `${criterion} first call`))
  await first.finished()

  const again = sendToolTurn(rig, a, 'image again', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_a2' })
  const jobId = await partJob(again, `${criterion} second call`)
  await rig.ended(jobId)
  await again.finished()
  assert.equal(askedForApproval(again), false, `${criterion}: the second call in A asked for no approval`)
  assert.equal(rig.backend.accepted.length, 2, `${criterion}: both calls in A submitted a job`)

  const c = await rig.conversation()
  const other = sendToolTurn(rig, c, 'image in C', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_c1' })
  await approvalAsked(other, 'call_c1')
  await answerApproval(rig, c, 'call_c1', GENERATE_IMAGE, 'deny')
  await other.finished()
  assert.equal(rig.backend.accepted.length, 2, `${criterion}: the denied call in C submitted no job`)
})

test('MGCH-C-002.5 after Always Allow on a generate_video call, a generate_video call in another chat runs with no approval', async (t) => {
  const criterion = 'MGCH-C-002.5'
  const rig = await ChatMediaRig.boot(t, { criterion })
  rig.backend.next(videoRender()).next(videoRender())
  const a = await rig.conversation()
  const first = sendToolTurn(rig, a, 'video', { call: GENERATE_VIDEO, args: { prompt: 'waves' }, id: 'call_v1' })
  await approvalAsked(first, 'call_v1')
  await answerApproval(rig, a, 'call_v1', GENERATE_VIDEO, 'always_allow')
  await rig.ended(await partJob(first, `${criterion} call in A`))
  await first.finished()

  const b = await rig.conversation()
  const inB = sendToolTurn(rig, b, 'video in B', { call: GENERATE_VIDEO, args: { prompt: 'waves' }, id: 'call_v2' })
  const jobId = await partJob(inB, `${criterion} call in B`)
  await rig.ended(jobId)
  await inB.finished()
  assert.equal(askedForApproval(inB), false, `${criterion}: the call in B asked for no approval`)
  assert.equal(rig.backend.accepted.length, 2, `${criterion}: both calls submitted a job`)
})

test('MGCH-C-002.6 with auto-allow on a generate_image call runs with no approval; a global Deny with auto-allow on denies it with no job', async (t) => {
  const criterion = 'MGCH-C-002.6'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const b = await rig.conversation()
  const allowed = sendToolTurn(rig, b, 'image with auto-allow', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_auto' })
  const jobId = await partJob(allowed, criterion)
  await rig.ended(jobId)
  await allowed.finished()
  assert.equal(askedForApproval(allowed), false, `${criterion}: no approval asked with auto-allow on`)
  assert.equal(rig.backend.accepted.length, 1, `${criterion}: exactly one job`)

  rig.daemon.deps.store.update((c) => {
    c.tools.toolPolicies = { ...(c.tools.toolPolicies ?? {}), [GENERATE_IMAGE]: 'deny' }
  })
  const denied = await sendToolTurn(rig, b, 'image with a global deny', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_global_deny' }).finished()
  assert.equal(askedForApproval(denied), false, `${criterion}: a global Deny asks for no approval`)
  assert.equal(denied.named('part_added').length, 0, `${criterion}: no generation part under a global Deny`)
  assert.equal(rig.backend.accepted.length, 1, `${criterion}: no job under a global Deny`)
  assert.match(String(rig.script.toolResultFor('call_global_deny')), /Deny/, `${criterion}: the model receives the existing Deny result`)
})
