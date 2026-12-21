// contract:mgen-media-register and contract:mgen-media-size-limit (checks.md): a file from outside a job registers
// under an origin when its content is an image or video within `value:mgen.media.max_bytes`, the one per-file limit
// that generated media share; anything else is refused and nothing is stored.
// Vectors: mgen_content_type ct-011, mgen_media_limit ml-001, ml-003, ml-004, ml-005, ml-006.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tmpDir } from '../../test-support/tmp'
import type { MediaRecord } from './test-support/contract-client'
import { fixtureFile, paddedPng, sha256, storedFiles, tempFiles } from './test-support/store-fixture'
import { DiskOutputBackend, hashFile, readStreamed, registerStreamed, writeSizeLimitFiles } from './test-support/store-upload'
import { bootStoreWorld, type StoreWorld } from './test-support/store-world'
import { bootMediaDaemon } from './test-support/media-daemon'
import { TestBackend } from './test-support/test-backend'
import { MGEN_VALUES } from './test-support/vectors'

async function chatMessage(w: StoreWorld) {
  const chat = await w.fixture.chat('import')
  return { chat, m1: { conversation: chat, message: w.fixture.question(chat, 'here are my pictures') } }
}

test('MGEN-C-055.1 registering a PNG under a chat message creates an item with a new ID that reads byte-identical and follows the message', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-055.1')
  const { chat, m1 } = await chatMessage(w)
  const png = fixtureFile('input-4x4.png')
  const first = await w.fixture.registerUnder(m1, png)
  const second = await w.fixture.registerUnder(m1, png)
  assert.notEqual(first.id, second.id, 'each registration gets a new media item ID')
  assert.deepEqual(first.origin, { kind: 'chat', ...m1 }, 'the item is stored under the given origin')
  const file = await w.daemon.client.mediaFile(first.id)
  assert.equal(file.status, 200)
  assert.equal(sha256(file.bytes), sha256(png.bytes), 'the item reads byte-identical')
  w.catalogue.add(first, [chat])
  w.catalogue.add(second, [chat])
  await w.fixture.deleteMessage(m1)
  w.catalogue.markDeleted(first.id)
  w.catalogue.markDeleted(second.id)
  assert.deepEqual(await w.judgedListing({}, 'listing after deleting m1'), [], 'the items follow m1’s deletion')
})

test('MGEN-C-055.2 registering a non-media file or one over value:mgen.register.max_bytes is refused and stores nothing', async (t) => {
  const w = await bootStoreWorld(t, 'MGEN-C-055.2')
  const { chat, m1 } = await chatMessage(w)
  const kept = await w.fixture.registerUnder(m1, fixtureFile('input-4x4.png'))
  w.catalogue.add(kept, [chat])
  const filesBefore = storedFiles(w.daemon)
  const origin = { kind: 'chat', ...m1 }

  const text = await w.daemon.client.register(fixtureFile('output-text-named.png'), { origin })
  assert.ok(text.status >= 400 && text.status < 500, `the text file is refused (answered ${text.status})`)
  const sizes = writeSizeLimitFiles(tmpDir('mgen-size-'))
  const over = await registerStreamed(w.daemon.origin, sizes.overLimit, 'video/mp4', { origin })
  assert.ok(over.status >= 400 && over.status < 500, `the file one byte over 2 GiB is refused (answered ${over.status})`)
  assert.deepEqual(storedFiles(w.daemon), filesBefore, 'no media file was stored')
  assert.deepEqual(tempFiles(w.daemon), [], 'no partial or temporary file is left')
  assert.deepEqual(await w.judgedListing({}, 'listing after the refusals'), [kept.id], 'listings show nothing new')
})

test('MGEN-C-055.3 a registered video and a backend output of exactly value:mgen.media.max_bytes are both accepted: one per-file limit', async (t) => {
  const sizes = writeSizeLimitFiles(tmpDir('mgen-size-'))
  const inner = new TestBackend()
  const daemon = await bootMediaDaemon({ backends: { test: new DiskOutputBackend(inner, sizes.atLimit, 'video/mp4') } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  const expected = await hashFile(sizes.atLimit)
  const origin = { kind: 'api', request: 'req-size-limit' }

  const registered = await registerStreamed(daemon.origin, sizes.atLimit, 'video/mp4', { origin })
  assert.ok(registered.status >= 200 && registered.status < 300, `the registration of exactly 2 GiB is accepted (answered ${registered.status})`)
  const submitted = await daemon.client.submit({ mode: 'text_to_video', prompt: 'waves', length_s: 4, origin })
  await events.waitForEnd(submitted.body.id, 600_000)
  const job = await daemon.client.status(submitted.body.id)
  assert.equal(job.body.state, 'done', 'the job streaming exactly 2 GiB ends done')
  for (const id of [(registered.body as unknown as MediaRecord).id, job.body.media_ids[0]]) {
    const record = (await daemon.client.mediaRead(id)).body
    assert.equal(record.bytes, MGEN_VALUES.mediaMaxBytes, `${id} records exactly value:mgen.media.max_bytes`)
    const read = await readStreamed(daemon.origin, id)
    assert.deepEqual({ bytes: read.bytes, sha256: read.sha256 }, { bytes: MGEN_VALUES.mediaMaxBytes, sha256: expected }, `${id} reads byte-identical`)
  }
  const overInputLimit = paddedPng(MGEN_VALUES.inputMaxBytes + 1)
  const png = await daemon.client.register(overInputLimit, { origin })
  assert.ok(png.status >= 200 && png.status < 300, `a PNG over the 25 MiB input image limit registers too (answered ${png.status})`)
})
