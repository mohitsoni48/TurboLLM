// MGCH-R20-SB-9, fixed now by the owner's decision: a generate call's job request key includes the reply message and
// the call's position in it, so two different calls of one reply never share a job, even when the engine reuses a
// call ID across rounds (`call_0` every round) or sends none. The request key still makes a replayed call idempotent
// (MGCH-C-101); it must not merge two calls. Tagged with MGCH-C-003.1, the criterion a merged call breaks (a call
// submits its own job).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import type { ChatTurn } from './test-support/chat-turn'
import { GENERATE_IMAGE, generationParts, jobRecord, turnMeta } from './test-support/tool-flow'

/** Runs one reply in which the model calls generate_image for a fox, then, after that result, for a cat, both with
 *  call ID `callId`, and answers each job's prompt, the parts' IDs and the results the model read. */
async function twoCallsSharingAnId(rig: ChatMediaRig, callId: string) {
  const chat = await rig.conversation()
  rig.script.next({ call: GENERATE_IMAGE, args: { prompt: 'a fox' }, id: callId })
  rig.script.next({ call: GENERATE_IMAGE, args: { prompt: 'a cat' }, id: callId })
  rig.script.next({ text: 'Both are done.' })
  const turn: ChatTurn = rig.send(chat, { content: 'a fox, then a cat' })
  const { assistantMessageId } = await turnMeta(turn)
  await turn.finished()
  const added = turn.named('part_added').map((f) => ({ partId: String(f.data.partId), jobId: String(f.data.jobId) }))
  const prompts: string[] = []
  for (const { jobId } of added) prompts.push(String((await jobRecord(rig, jobId)).requested.prompt))
  const parts = await generationParts(rig, chat, assistantMessageId, rig.opts.criterion)
  return { added, prompts, parts }
}

for (const { name, callId } of [
  { name: 'reused across rounds ("call_0" each round)', callId: 'call_0' },
  { name: 'empty (the engine sent none)', callId: '' },
]) {
  test(`MGCH-C-003.1 (MGCH-R20-SB-9) two generate_image calls of one reply whose call ID is ${name} each submit their own job and own part`, async (t) => {
    const criterion = `MGCH-C-003.1 SB-9 ${callId || 'empty'}`
    const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })

    const { added, prompts, parts } = await twoCallsSharingAnId(rig, callId)

    assert.equal(rig.backend.accepted.length, 2, `${criterion}: the backend received one job per call, not one for both`)
    assert.equal(added.length, 2, `${criterion}: each call opened its own part: ${JSON.stringify(added)}`)
    assert.notEqual(added[0].jobId, added[1].jobId, `${criterion}: the second call was answered with the first call's job`)
    assert.deepEqual(prompts, ['a fox', 'a cat'], `${criterion}: each job renders its own call's prompt`)
    assert.equal(new Set(parts.map((part) => part.partId)).size, 2, `${criterion}: the stored parts have distinct IDs: ${JSON.stringify(parts.map((p) => p.partId))}`)
    assert.deepEqual(parts.map((part) => part.jobId), added.map((a) => a.jobId), `${criterion}: each stored part names its own job`)
  })
}

test('MGCH-C-003.1 (MGCH-R20-SB-9) the second call reusing a call ID reads a result naming its own job, not the first call\'s', async (t) => {
  const criterion = 'MGCH-C-003.1 SB-9 result'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })

  const { added } = await twoCallsSharingAnId(rig, 'call_0')

  assert.equal(added.length, 2, `${criterion}: precondition, two parts`)
  const results = rig.script.toolResults().filter((result) => result.toolCallId === 'call_0')
  assert.equal(results.length, 2, `${criterion}: the model's last request carries both results`)
  const second = JSON.parse(results[1].content) as Record<string, unknown>
  const named = await jobRecord(rig, String(second.job_id))
  assert.equal(named.requested.prompt, 'a cat', `${criterion}: the second result names the job of the cat call, not the fox's: ${results[1].content}`)
})
