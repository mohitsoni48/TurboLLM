// measure:msti-serve-memory for MSTI-C-004.13 (MSTI-C-104): a 1 GiB item read through each of the three serve routes,
// the parent's media file read, a gallery download address and the API's video content, by a client reading 1 MiB
// every 5 ms, gives the stored bytes while the daemon's resident memory grows by at most
// value:mggl.export.max_memory_bytes. Repeated 3 times. Not part of the default test glob (*.test.ts): it writes a
// 1 GiB file. Run with
//   cd turbollm && TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=0 src/media/test/integrity/msti-serve-memory.measure.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { ChatFixture } from '../test-support/store-fixture'
import { registerStreamed } from '../test-support/store-upload'
import { assertLeanRead, bootLargeVideoDaemon, oneGibVideo, pacedRead } from './test-support/serve-memory'

const RUNS = 3

test('MSTI-C-004.13 measure:msti-serve-memory a 1 GiB item read through the parent file read, a gallery download address and the API content gives its bytes within value:mggl.export.max_memory_bytes of memory growth', { timeout: 3_600_000 }, async (t) => {
  const video = await oneGibVideo()
  const { daemon, ungranted, ungrantedHeaders } = await bootLargeVideoDaemon(t, video)
  const events = daemon.subscribe()
  assert.equal(await events.opened, 200, 'the owner subscriber opened')
  const fixture = new ChatFixture(daemon, 'MSTI-C-004.13')
  const message = fixture.answer(await fixture.chat('G'))
  const registered = await registerStreamed(daemon.origin, video.path, 'video/mp4', { origin: { kind: 'chat', conversation: message.conversation, message: message.message } })
  assert.equal(registered.status, 201, `registering G answered ${registered.status} ${JSON.stringify(registered.body).slice(0, 200)}`)
  const g = String(registered.body.id)
  const created = await ungranted.json('POST', '/v1/videos', { prompt: 'a lighthouse at dusk' }).answer
  assert.equal(created.status, 200, `creating Q answered ${created.status} ${created.text.slice(0, 200)}`)
  const q = String(created.body.id)
  await events.waitForEnd(q, 600_000)
  assert.equal((await daemon.client.status(q)).body.state, 'done', 'Q completed')
  const gallery = GalleryClient.owner(daemon.origin)
  const expected = { status: 200, sha256: video.sha256 }

  for (let run = 1; run <= RUNS; run++) {
    assertLeanRead(await pacedRead(`${daemon.origin}/api/v1/media/${g}/file`), expected, `run ${run}: parent file read of G`)
    const address = await gallery.address(g, { purpose: 'download', tz: 'UTC' })
    assert.equal(address.status, 200, `the download address answered ${address.status}`)
    const target = new URL(address.body.url, daemon.origin)
    assertLeanRead(await pacedRead(`${daemon.origin}${target.pathname}${target.search}`), expected, `run ${run}: gallery download of G`)
    assertLeanRead(await pacedRead(`${daemon.origin}/v1/videos/${q}/content`, ungrantedHeaders), expected, `run ${run}: API content of Q`)
  }
})
