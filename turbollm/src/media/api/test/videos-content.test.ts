// checks.md contract:mgap-video-content on the api-daemon: the content of a completed video is the stored item's bytes
// with its video content type, single byte ranges are honoured as vectors/mgap_byte_range.json says, and a video not
// completed answers 409 video_not_ready (MGAP-C-042.1 to .3, MGAP-C-112). test-backend writes
// fixtures/video-with-metadata.mp4 (16707 bytes, `udta` metadata included) for video C.
import assert from 'node:assert/strict'
import test from 'node:test'
import { apiFixtureBytes, bootApiWorld, errorOf, filled, HELD, loadApiVectors, until, videoOutput } from './test-support/jobs-api'

const FIXTURE = apiFixtureBytes('video-with-metadata.mp4')

interface RangeInput {
  size: number
  range: string | null
}

interface RangeExpect {
  status: number
  first?: number
  last?: number
  length?: number
}

test('MGAP-C-042.1 MGAP-C-042.2 MGAP-C-042.3 content is the stored video byte for byte, ranges answer 206 with exactly their bytes, and a video in progress answers 409', async (t) => {
  const world = await bootApiWorld(t, { scripts: [videoOutput(), HELD] })
  const created = await world.loopback.json('POST', '/v1/videos', { prompt: 'waves' }).answer
  assert.equal(created.status, 200, `create answered ${created.status} ${created.text.slice(0, 300)}`)
  const videoC = String(created.body.id)
  await world.events.waitForEnd(videoC)

  const whole = await world.loopback.open('GET', `/v1/videos/${videoC}/content`, { headers: {} }).headers
  const bytes = Buffer.from(await whole.arrayBuffer())
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('content-type'), 'video/mp4')
  assert.equal(whole.headers.get('content-length'), String(FIXTURE.length))
  assert.ok(bytes.equals(FIXTURE), 'the bytes of the fixture, udta metadata included')
  const mediaId = (await world.daemon.client.status(videoC)).body.record.media_ids[0]
  assert.ok(bytes.equals((await world.daemon.client.mediaFile(mediaId)).bytes), 'the bytes of the stored item')

  const vectors = loadApiVectors<RangeInput, RangeExpect>('mgap_byte_range')
  for (const entry of vectors.cases) {
    const headers: Record<string, string> = entry.input.range ? { Range: entry.input.range } : {}
    const res = await world.loopback.open('GET', `/v1/videos/${videoC}/content`, { headers }).headers
    const body = Buffer.from(await res.arrayBuffer())
    assert.equal(res.status, entry.expect.status, `${entry.id} ${entry.note}`)
    if (entry.expect.status === 206) {
      const { first, last, length } = entry.expect as Required<RangeExpect>
      assert.ok(body.equals(FIXTURE.subarray(first, last + 1)), `${entry.id}: exactly bytes ${first} to ${last}`)
      assert.equal(body.length, length)
      assert.equal(res.headers.get('content-range'), `bytes ${first}-${last}/${FIXTURE.length}`, `${entry.id} Content-Range`)
    }
  }

  const pending = await world.loopback.json('POST', '/v1/videos', { prompt: 'still rendering' }).answer
  const videoP = String(pending.body.id)
  await until(() => world.backend.accepted.some((a) => a.job.id === videoP), 'P renders')
  const notReady = await world.loopback.get(`/v1/videos/${videoP}/content`)
  const error = errorOf(notReady)
  assert.deepEqual({ status: notReady.status, code: error.code, type: error.type }, { status: 409, code: 'video_not_ready', type: 'invalid_request_error' }, notReady.text.slice(0, 300))
  assert.equal(error.message, filled('mgap.error.video_not_ready', { id: videoP, status: 'in_progress' }), 'the message names the video and its status')
})
