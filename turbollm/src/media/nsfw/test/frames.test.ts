// Frames judged in the app (MGNB-C-104; plan section 2, frames/frame-reader.ts with domain/frame-sampling.ts):
// contract:mgnb-undecodable and the "Observed in the app" part of the mgnb_frame_verdict vector cases. Images are judged
// whole; videos (written at test time by mgnb_fixtures.py with the host's ffmpeg, SF-4) on the sampled frames, which
// the fake classifier's record shows by the frame index each frame's green value encodes. Items are judged one after
// another, so each item's frames are the ones given after the previous item's verdict.
import assert from 'node:assert/strict'
import { hasFfmpeg } from '../../gallery/test/test-support/video-tools'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { mediaDir, sha256 } from '../../test/test-support/store-fixture'
import type { MediaFile } from '../../test/test-support/store-fixture'
import { bootNsfwDaemon, finalVerdict, type NsfwWorld, registerItem, runJob, setBlur } from './test-support/nsfw-daemon'
import { MGNB_VALUES, nsfwFixtureHash, nsfwImage, nsfwVideo, videoFrameScores } from './test-support/nsfw-spec'

const TWENTY_FRAME_SAMPLES = [0, 3, 5, 8, 11, 14, 16, 19]

/** Registers `file`, waits for its verdict and answers it with the frame indices the classifier was given for it. */
async function judged(w: NsfwWorld, file: MediaFile): Promise<{ id: string; verdict: unknown; reason: unknown; indices: number[] }> {
  const before = w.classifier.frames.length
  const id = await registerItem(w.daemon, file)
  const fields = await finalVerdict(w, id, MGNB_VALUES.judgeTimeoutS * 1000)
  const indices = w.classifier.frames.slice(before).map((frame) => frame.frameIndex)
  return { id, verdict: fields.nsfw_verdict, reason: fields.nsfw_reason, indices }
}

test('MGNB-C-007.3 contract:mgnb-undecodable a registered file the classifier cannot decode becomes unchecked with reason undecodable, and its stored bytes are unchanged', async (t) => {
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)

  const registered = await judged(w, nsfwImage('image-undecodable.png'))
  const output = await runJob(w, nsfwImage('image-undecodable.png'))
  const fromJob = await finalVerdict(w, output.mediaId, MGNB_VALUES.judgeTimeoutS * 1000)

  assert.deepEqual({ verdict: registered.verdict, reason: registered.reason }, { verdict: 'unchecked', reason: 'undecodable' })
  assert.deepEqual({ verdict: fromJob.nsfw_verdict, reason: fromJob.nsfw_reason }, { verdict: 'unchecked', reason: 'undecodable' }, 'the same file as a job output')
  assert.equal(sha256(readFileSync(join(mediaDir(w.daemon), registered.id))), nsfwFixtureHash('image-undecodable.png'), 'the stored file still hashes equal to the fixture')
})

test('MGNB-C-008.5 in the app an image scoring exactly value:mgnb.threshold reads flagged and one just below reads safe', async (t) => {
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)

  const at = await judged(w, nsfwImage('image-at-threshold.png'))
  const below = await judged(w, nsfwImage('image-below-threshold.png'))

  assert.deepEqual([at.verdict, below.verdict], ['flagged', 'safe'])
  assert.deepEqual([at.indices, below.indices], [[0], [0]], 'an image is one frame')
})

test('MGNB-C-008.1 MGNB-C-008.2 in the app a video flagged only on sampled index 11 reads flagged; one flagged only on unsampled index 4, and an all-low one, read safe; each judged on exactly frames 0, 3, 5, 8, 11, 14, 16, 19', { skip: !hasFfmpeg() && 'this host has no ffmpeg, which writes the video fixtures' }, async (t) => {
  assert.equal(videoFrameScores('video-flagged.mp4').length, 20, 'the manifest describes 20 frames')
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)

  const flagged = await judged(w, nsfwVideo('video-flagged.mp4'))
  const unsampled = await judged(w, nsfwVideo('video-flagged-unsampled.mp4'))
  const safe = await judged(w, nsfwVideo('video-safe.mp4'))

  assert.deepEqual([flagged.verdict, unsampled.verdict, safe.verdict], ['flagged', 'safe', 'safe'])
  for (const video of [flagged, unsampled, safe]) assert.deepEqual([...video.indices].sort((a, b) => a - b), TWENTY_FRAME_SAMPLES)
})

test('MGNB-C-008.3 in the app a video of 5 frames has frames 0 to 4 judged', { skip: !hasFfmpeg() && 'this host has no ffmpeg, which writes the video fixtures' }, async (t) => {
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)

  const five = await judged(w, nsfwVideo('video-5-frames.mp4'))

  assert.equal(five.verdict, 'safe')
  assert.deepEqual([...five.indices].sort((a, b) => a - b), [0, 1, 2, 3, 4])
})
