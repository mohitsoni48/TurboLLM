// characterisation (chat RP-33, CHEF-C-020): flow:chef-tool-args-parsed. A tool call whose argument text parses, or
// is empty, runs as today: approval and the tool get those arguments, empty text being no arguments. Passes on the
// base commit and after the argument reader moves into tool-arguments.ts.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { answerApproval, approvalAsked, FEATURE_DEADLINE_MS, GENERATE_IMAGE, jobRecord, partJob } from '../media/test/test-support/tool-flow'

describe('flow:chef-tool-args-parsed (characterisation)', () => {
  it('CHEF-C-020.1 a generate_image call with valid arguments reaches the approval bar and, allowed, submits one job whose requested prompt is "a cat" (ta-001)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-020.1' })
    const conv = await rig.conversation()
    rig.script.next({ call: GENERATE_IMAGE, argsText: '{"prompt": "a cat"}', id: 'call_cat' })
    rig.script.next({ text: 'Done.' })

    const turn = rig.send(conv, { content: 'draw' })
    await approvalAsked(turn, 'call_cat')
    assert.deepEqual(await rig.jobIds(), [], 'no job while the approval waits')
    await answerApproval(rig, conv, 'call_cat', GENERATE_IMAGE, 'allow')
    const jobId = await partJob(turn, 'CHEF-C-020.1')
    await rig.waitForAccepted(1, FEATURE_DEADLINE_MS)
    await turn.finished()

    assert.equal(rig.backend.accepted.length, 1, 'exactly one job')
    assert.equal((await jobRecord(rig, jobId)).requested.prompt, 'a cat')
  })

  it('CHEF-C-020.2 a call with empty argument text runs with no arguments and its result reaches the model (ta-002)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-020.2', autoAllow: true })
    const conv = await rig.conversation()
    rig.script.next({ call: 'list_agents', argsText: '', id: 'call_empty' })
    rig.script.next({ text: 'Done.' })

    const turn = await rig.send(conv, { content: 'run it' }).finished()

    const done = turn.named('tool_call').find((f) => f.data.id === 'call_empty' && f.data.status !== 'pending' && f.data.status !== 'awaiting_approval')
    assert.deepEqual(done?.data.args, {}, 'the call ran with no arguments')
    assert.equal(rig.script.toolResultFor('call_empty'), 'No custom agents exist yet. Use create_agent to make one.', "the tool's own result reached the model")
    assert.equal(turn.replyText(), 'Done.')
  })
})
