// contract:mgch-output-choice (MGCH-C-020.1-.3): the send's `output` field. `auto` leaves the message to the model;
// `image` or `video` forces a generation of the whole text with the generation fields sent beside it
// (send-route.ts, forced-send.ts).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { jobRecord, lastUserText, sendForced } from './test-support/forced-send'

describe('contract:mgch-output-choice', () => {
  it('MGCH-C-020.1 output auto: "hello" is answered by the model (one request), and an output video send beside it asks none', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-020.1' })
    const conv = await rig.conversation()
    rig.script.next({ text: 'hello back' })

    const plain = await rig.send(conv, { content: 'hello', output: 'auto' }).finished()
    assert.equal(plain.named('part_added').length, 0, 'output auto opens no generation part')
    assert.equal(plain.replyText(), 'hello back')
    const forced = await sendForced(rig, conv, { content: 'waves', output: 'video' })
    await forced.turn.finished()

    assert.equal(rig.script.requests.length, 1, 'only the output auto send reached the model')
    assert.equal(lastUserText(rig.script.requests[0]), 'hello')
  })

  it('MGCH-C-020.2 output video: "waves" submits a text_to_video job with prompt "waves" and the model receives no request', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-020.2' })
    const conv = await rig.conversation()

    const forced = await sendForced(rig, conv, { content: 'waves', output: 'video' })
    await rig.ended(forced.jobId)

    const record = await jobRecord(rig, forced.jobId)
    assert.deepEqual({ mode: record.mode, prompt: record.requested.prompt }, { mode: 'text_to_video', prompt: 'waves' })
    assert.equal(rig.backend.accepted.length, 1)
    assert.equal(rig.script.requests.length, 0, 'the model received no request')
  })

  it('MGCH-C-020.3 output image with seed 7 and steps 20 submits a job whose requested seed is 7 and steps 20', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-020.3' })
    const conv = await rig.conversation()

    const forced = await sendForced(rig, conv, { content: 'fox', output: 'image', seed: 7, steps: 20 })
    await rig.ended(forced.jobId)

    const record = await jobRecord(rig, forced.jobId)
    assert.deepEqual(
      { mode: record.mode, prompt: record.requested.prompt, seed: record.requested.seed, steps: record.requested.steps },
      { mode: 'text_to_image', prompt: 'fox', seed: 7, steps: 20 },
    )
    assert.equal(record.resolved.seed, 7, 'the job runs with the requested seed')
  })
})
