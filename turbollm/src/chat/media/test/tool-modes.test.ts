// flow:mgch-tool-modes (MGCH-C-001.2, MGCH-C-001.3): the four job modes a generate call makes, from the tool and the
// presence of `input_image`, with the attached image's bytes reaching the backend for the two input jobs only.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixtureBytes } from '../../../media/test/test-support/vectors'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { attachInputImage, GENERATE_IMAGE, GENERATE_VIDEO, jobRecord, partJob, sendToolTurn, videoRender } from './test-support/tool-flow'

const TURNS = [
  { name: 'image_text', call: GENERATE_IMAGE, args: { prompt: 'fox' }, input: false, mode: 'text_to_image' },
  { name: 'image_input', call: GENERATE_IMAGE, args: { prompt: 'fox' }, input: true, mode: 'image_to_image' },
  { name: 'video_text', call: GENERATE_VIDEO, args: { prompt: 'waves', length_s: 4 }, input: false, mode: 'text_to_video' },
  { name: 'video_input', call: GENERATE_VIDEO, args: { prompt: 'waves' }, input: true, mode: 'image_to_video' },
] as const

test('MGCH-C-001.2 MGCH-C-001.3 generate_image and generate_video calls make text_to_image, image_to_image, text_to_video and image_to_video jobs, the attached image reaching the backend for the input jobs only', async (t) => {
  const criterion = 'MGCH-C-001.2 MGCH-C-001.3'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  const a1 = await attachInputImage(rig, chat)

  const jobs: { jobId: string; input: boolean; mode: string }[] = []
  for (const turn of TURNS) {
    if (turn.call === GENERATE_VIDEO) rig.backend.next(videoRender())
    const args = turn.input ? { ...turn.args, input_image: a1 } : turn.args
    const sent = sendToolTurn(rig, chat, 'go', { call: turn.call, args, id: `call_${turn.name}` })
    const jobId = await partJob(sent, `${criterion} ${turn.name}`)
    await rig.ended(jobId)
    await sent.finished()
    jobs.push({ jobId, input: turn.input, mode: turn.mode })
  }

  const modes = await Promise.all(jobs.map(async (job) => (await jobRecord(rig, job.jobId)).mode))
  assert.deepEqual(modes, TURNS.map((turn) => turn.mode), `${criterion}: job modes in call order`)
  const input = fixtureBytes('input-4x4.png')
  for (const job of jobs) {
    const accepted = rig.backend.accepted.find((a) => a.job.id === job.jobId)
    assert.ok(accepted, `${criterion}: the backend accepted ${job.mode} job ${job.jobId}`)
    const bytes = accepted.inputs.image?.bytes
    if (job.input) assert.ok(bytes && Buffer.from(bytes).equals(input), `${criterion}: ${job.mode} received the bytes of input-4x4.png`)
    else assert.ok(!bytes, `${criterion}: ${job.mode} received no input image`)
  }
})
