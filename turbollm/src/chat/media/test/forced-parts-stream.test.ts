// contract:mgch-reply-parts (MGCH-C-021.2, MGCH-C-021.3), the data half of flow:mgch-inline-results (MGCH-C-037.3)
// and contract:mgch-turn-stream (MGCH-C-022.1, MGCH-C-022.2): what the conversation read and the turn stream carry
// for a forced reply's generation part (reply-parts.ts, generation-parts-store.ts, part-stream.ts). MGCH-C-021.1
// (text, image, text in a tool reply) is the tool helper's.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fixtureBytes } from '../../../media/test/test-support/vectors'
import { ChatMediaRig, type ReplyPartView } from './test-support/chat-media-rig'
import type { TurnFrame } from './test-support/chat-turn'
import { chatFixtureBytes } from './test-support/chat-vectors'
import { FEATURE_DEADLINE_MS, onlyGenerationPart, sendForced, storedMessage } from './test-support/forced-send'

/** The parent's 16x8 H.264 MP4 of 2.000 s (progress-outputs.test.ts); the chat fixtures hold no video. */
const VIDEO_FIXTURE = fileURLToPath(new URL('../../../media/test/fixtures/video-16x8-2s.mp4', import.meta.url))
const VIDEO_DURATION_S = 2
/** How close the stored duration must be: the parent's own check of this fixture allows the same. */
const DURATION_TOLERANCE_S = 0.05

function mediaParts(parts: ReplyPartView[] | undefined): ReplyPartView[] {
  return (parts ?? []).filter((p) => p.type === 'image' || p.type === 'video')
}

function seqs(frames: TurnFrame[]): number[] {
  return frames.flatMap((f) => (f.seq === null ? [] : [f.seq]))
}

function isConsecutive(numbers: number[]): boolean {
  return numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1)
}

describe('contract:mgch-reply-parts', () => {
  it('MGCH-C-021.2 an image result is a part with its media item ID, type image, width 16 and height 9', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-021.2 image' })
    const conv = await rig.conversation()
    rig.backend.next({ outputs: [{ name: 'wide.png', declaredType: 'image/png', bytes: chatFixtureBytes('output-wide-16x9.png') }] })

    const forced = await sendForced(rig, conv, { content: 'a wide field', output: 'image' })
    const end = await rig.ended(forced.jobId)
    await forced.turn.finished()

    const mediaIds = (end.data.end as { media_ids?: string[] }).media_ids ?? []
    assert.equal(mediaIds.length, 1, 'the job stored one item')
    const reply = await storedMessage(rig, conv, forced.assistantMessageId)
    const shown = mediaParts(reply.parts)
    assert.equal(shown.length, 1, `one media part: ${JSON.stringify(reply.parts)}`)
    assert.deepEqual(
      { type: shown[0].type, mediaId: shown[0].mediaId, jobId: shown[0].jobId, width: shown[0].width, height: shown[0].height },
      { type: 'image', mediaId: mediaIds[0], jobId: forced.jobId, width: 16, height: 9 },
    )
    const item = onlyGenerationPart(reply).mediaItems[0]
    assert.deepEqual({ id: item?.id, type: item?.type, width: item?.width, height: item?.height }, { id: mediaIds[0], type: 'image', width: 16, height: 9 })
  })

  it('MGCH-C-021.2 a video result is a part with type video and a duration of 2 s', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-021.2 video' })
    const conv = await rig.conversation()
    rig.backend.next({ outputs: [{ name: 'waves.mp4', declaredType: 'video/mp4', bytes: readFileSync(VIDEO_FIXTURE) }] })

    const forced = await sendForced(rig, conv, { content: 'waves', output: 'video' })
    const end = await rig.ended(forced.jobId)
    await forced.turn.finished()

    const mediaIds = (end.data.end as { media_ids?: string[] }).media_ids ?? []
    const reply = await storedMessage(rig, conv, forced.assistantMessageId)
    const shown = mediaParts(reply.parts)
    assert.equal(shown.length, 1, `one media part: ${JSON.stringify(reply.parts)}`)
    assert.deepEqual({ type: shown[0].type, mediaId: shown[0].mediaId }, { type: 'video', mediaId: mediaIds[0] })
    assert.equal(typeof shown[0].durationS, 'number', `the video part carries its duration: ${JSON.stringify(shown[0])}`)
    assert.ok(Math.abs((shown[0].durationS as number) - VIDEO_DURATION_S) < DURATION_TOLERANCE_S, `duration ${String(shown[0].durationS)} s`)
  })

  it('MGCH-C-021.3 a read while the job is held at step 4 holds the generation part with the job ID and state rendering', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-021.3' })
    const conv = await rig.conversation()
    rig.backend.next({ holdBeforeStep: 4, stepsPerPass: 8 })

    const forced = await sendForced(rig, conv, { content: 'held', output: 'image' })
    await rig.jobEvent(forced.jobId, (data) => data.step === 4, 'at step 4', FEATURE_DEADLINE_MS)

    const reply = await storedMessage(rig, conv, forced.assistantMessageId)
    const part = onlyGenerationPart(reply)
    assert.deepEqual({ jobId: part.jobId, lastState: part.lastState }, { jobId: forced.jobId, lastState: 'rendering' })
    const shown = (reply.parts ?? []).filter((p) => p.type === 'generation')
    assert.deepEqual(
      shown.map((p) => ({ jobId: p.jobId, state: p.state })),
      [{ jobId: forced.jobId, state: 'rendering' }],
      'the parts view shows the running generation',
    )
    rig.backend.release(forced.jobId)
    await rig.ended(forced.jobId)
  })
})

describe('flow:mgch-inline-results (data half)', () => {
  it('MGCH-C-037.3 a job with two outputs gives its reply two image parts (vector mgch_reply_parts/rp-003)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-037.3' })
    const conv = await rig.conversation()
    rig.backend.next({
      outputs: [
        { name: 'one.png', declaredType: 'image/png', bytes: fixtureBytes('output-with-metadata.png') },
        { name: 'two.png', declaredType: 'image/png', bytes: fixtureBytes('output-second.png') },
      ],
    })

    const forced = await sendForced(rig, conv, { content: 'two foxes', output: 'image' })
    const end = await rig.ended(forced.jobId)
    await forced.turn.finished()

    const mediaIds = (end.data.end as { media_ids?: string[] }).media_ids ?? []
    assert.equal(mediaIds.length, 2, 'the job stored two items')
    const reply = await storedMessage(rig, conv, forced.assistantMessageId)
    assert.deepEqual(
      mediaParts(reply.parts).map((p) => ({ type: p.type, jobId: p.jobId, mediaId: p.mediaId })),
      mediaIds.map((id) => ({ type: 'image', jobId: forced.jobId, mediaId: id })),
    )
  })
})

describe('contract:mgch-turn-stream', () => {
  it('MGCH-C-022.1 the turn stream sends part_added naming the job before any job_progress, then progress and one part_done, with increasing seq', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-022.1' })
    const conv = await rig.conversation()
    rig.backend.next({ stepsPerPass: 20 })

    const forced = await sendForced(rig, conv, { content: 'fox', output: 'image' })
    await forced.turn.finished()

    const frames = forced.turn.frames
    const added = frames.findIndex((f) => f.event === 'part_added')
    const firstProgress = frames.findIndex((f) => f.event === 'job_progress')
    assert.equal(frames[added].data.jobId, forced.jobId)
    assert.ok(firstProgress > added, `part_added (frame ${added}) comes before the first job_progress (frame ${firstProgress})`)
    const progress = forced.turn.named('job_progress')
    assert.ok(progress.length >= 1 && progress.every((f) => f.data.jobId === forced.jobId && f.data.partId === forced.partId), 'progress names the part and its job')
    const done = forced.turn.named('part_done')
    assert.equal(done.length, 1, 'exactly one part_done')
    assert.deepEqual({ jobId: done[0].data.jobId, state: done[0].data.state }, { jobId: forced.jobId, state: 'done' })
    const numbered = seqs(frames)
    assert.ok(
      numbered.every((n, i) => i === 0 || n > numbered[i - 1]),
      `sequence numbers increase: ${numbered.join(',')}`,
    )
    assert.ok(
      [frames[added], ...progress, done[0]].every((f) => f.seq !== null),
      'every part frame carries a sequence number',
    )
  })

  it('MGCH-C-022.2 a viewer reattaching at step 8 first gets the parts so far (stage rendering, step at least 8), then live frames whose seq continue without gaps', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-022.2' })
    const conv = await rig.conversation()
    rig.backend.next({ stepsPerPass: 20, holdBeforeStep: 8 })

    const forced = await sendForced(rig, conv, { content: 'fox', output: 'image' })
    await forced.turn.waitFor((f) => f.event === 'job_progress' && f.data.step === 8, 'progress at step 8', FEATURE_DEADLINE_MS)
    const seenByFirst = Math.max(...seqs(forced.turn.frames))
    const second = rig.follow(conv, { run: forced.assistantMessageId, fromSeq: seenByFirst + 1 })
    const parts = await second.waitForEvent('parts', FEATURE_DEADLINE_MS)
    rig.backend.release(forced.jobId)
    await Promise.all([forced.turn.finished(), second.finished()])

    const snapshot = ((parts.data.parts ?? []) as Record<string, unknown>[]).find((p) => p.jobId === forced.jobId)
    assert.ok(snapshot, `the parts frame holds the generation part: ${JSON.stringify(parts.data)}`)
    assert.equal(snapshot.partId, forced.partId)
    assert.equal(snapshot.stage, 'rendering')
    assert.ok(Number(snapshot.step) >= 8, `step ${String(snapshot.step)} is at least 8`)
    const live = second.frames.filter((f) => f.seq !== null && f.event !== 'parts')
    const firstLive = second.frames.indexOf(live[0])
    assert.ok(live.length > 0 && second.frames.indexOf(parts) < firstLive, 'the parts frame comes before any live frame')
    const liveSeqs = seqs(live)
    assert.equal(liveSeqs[0], seenByFirst + 1, "the second viewer's frames continue the first viewer's")
    assert.ok(isConsecutive(liveSeqs), `no gap: ${liveSeqs.join(',')}`)
    assert.deepEqual(liveSeqs, seqs(forced.turn.frames).filter((n) => n > seenByFirst), 'both viewers see the same later frames')
    assert.equal(second.named('part_done').length, 1, 'the second viewer sees the part end')
  })
})
