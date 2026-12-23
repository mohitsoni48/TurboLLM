// Characterisation suite of media-store-integrity (MSTI-C-001.1, MSTI-C-107), measure:mggl-download-memory for
// MGGL-C-020.5: a registered 1 GiB video downloads through a gallery download address with the same bytes, three times
// and once resumed from its middle by a range request, while the daemon's resident memory grows by at most
// `value:mggl.export.max_memory_bytes`. Not part of the default test glob (*.test.ts): it writes a 1 GiB file. Run with
//   cd turbollm && TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=0 src/media/test/characterisation/msti-char-memory.measure.ts
//
// base: 4b04a399 (see msti-char-suite.ts for pinned)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { ChatFixture } from '../test-support/store-fixture'
import { registerStreamed } from '../test-support/store-upload'
import { assertLeanRead, bootLargeVideoDaemon, oneGibVideo, pacedRead, sha256From } from '../integrity/test-support/serve-memory'

const RUNS = 3
const HALF = 512 * 1024 * 1024

test('MGGL-C-020.5 characterisation measure:mggl-download-memory a 1 GiB video downloads with the same bytes, whole and resumed from its middle, within value:mggl.export.max_memory_bytes of memory growth', { timeout: 1_800_000 }, async (t) => {
  const video = await oneGibVideo()
  const { daemon } = await bootLargeVideoDaemon(t, video)
  const fixture = new ChatFixture(daemon, 'MGGL-C-020.5')
  const message = fixture.answer(await fixture.chat('A'))
  const registered = await registerStreamed(daemon.origin, video.path, 'video/mp4', { origin: { kind: 'chat', conversation: message.conversation, message: message.message } })
  assert.equal(registered.status, 201, `registering video-1gib.mp4 answered ${registered.status} ${JSON.stringify(registered.body).slice(0, 200)}`)
  const id = String(registered.body.id)
  const gallery = GalleryClient.owner(daemon.origin)
  const downloadUrl = async () => {
    const address = await gallery.address(id, { purpose: 'download', tz: 'UTC' })
    assert.equal(address.status, 200, `the download address answered ${address.status}`)
    const target = new URL(address.body.url, daemon.origin)
    return `${daemon.origin}${target.pathname}${target.search}`
  }
  for (let run = 1; run <= RUNS; run++) assertLeanRead(await pacedRead(await downloadUrl()), { status: 200, sha256: video.sha256 }, `download run ${run}`)
  const resumed = await pacedRead(await downloadUrl(), { range: `bytes=${HALF}-` })
  assertLeanRead(resumed, { status: 206, sha256: await sha256From(video, HALF) }, 'download resumed from its middle')
})
