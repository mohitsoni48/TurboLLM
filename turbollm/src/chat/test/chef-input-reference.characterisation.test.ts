// contract:chef-input-reference (CHEF-C-095.1, CHEF-C-095.2, CHEF-C-110): an input image reference resolves as today
// once the chat's media port asks the media repository whether the chat references the item. Characterisation of
// MGCH-C-006: passes on the base (the port's own SELECT) and after RP-54 (the repository read). A generate call naming
// an image of its own chat submits an image to image job with that image's bytes; one naming another chat's image is
// refused invalid_input on input_image with no job.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fixtureBytes } from '../../media/test/test-support/vectors'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { GENERATE_IMAGE, generateInChat, partJob, sendToolTurn, structuredResult } from '../media/test/test-support/tool-flow'

const SECOND_OUTPUT = { outputs: [{ name: 'ComfyUI_00002_.png', declaredType: 'image/png', bytes: fixtureBytes('output-second.png') }] }

describe('contract:chef-input-reference (characterisation)', () => {
  it('CHEF-C-095.1 a generate call naming an image generated earlier in the same chat submits a job with it as input', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-095.1', autoAllow: true })
    const c1 = await rig.conversation()
    const m1 = await generateInChat(rig, c1, { call: GENERATE_IMAGE, args: { prompt: 'a red fox' }, id: 'call_m1' })
    const stored = await rig.client.mediaFile(m1.mediaId)
    assert.equal(stored.status, 200, 'precondition: M1 is stored')

    const turn = sendToolTurn(rig, c1, 'edit it', { call: GENERATE_IMAGE, args: { prompt: 'make it blue', input_image: m1.reference }, id: 'call_use_m1' })
    const jobId = await partJob(turn, 'CHEF-C-095.1')
    await rig.ended(jobId)
    await turn.finished()

    const accepted = rig.backend.accepted.find((a) => a.job.id === jobId)
    assert.ok(accepted, 'the backend accepted the job')
    assert.equal(accepted.job.mode, 'image_to_image')
    assert.ok(Buffer.from(accepted.inputs.image?.bytes ?? []).equals(stored.bytes), "the job's input is M1's stored file")
  })

  it('CHEF-C-095.2 a generate call naming an image of another chat is refused invalid_input naming the input image', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-095.2', autoAllow: true })
    const c4 = await rig.conversation()
    const m2 = await generateInChat(rig, c4, { call: GENERATE_IMAGE, args: { prompt: 'a cat' }, id: 'call_m2' }, SECOND_OUTPUT)
    const c1 = await rig.conversation()
    const acceptedBefore = rig.backend.accepted.length

    const turn = await sendToolTurn(rig, c1, 'edit that', { call: GENERATE_IMAGE, args: { prompt: 'make it red', input_image: m2.reference }, id: 'call_use_m2' }).finished()

    const result = structuredResult(rig, 'call_use_m2', 'CHEF-C-095.2')
    assert.deepEqual({ status: result.status, category: result.category, fields: result.fields }, { status: 'refused', category: 'invalid_input', fields: ['input_image'] })
    assert.equal(rig.backend.accepted.length, acceptedBefore, 'no job was made')
    assert.equal(turn.named('part_added').length, 0, 'no generation part')
  })
})
