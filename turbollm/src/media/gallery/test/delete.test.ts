// Deleting items from the gallery on the media host (MGGL-C-107 over the parent's Media delete, SF-9 accepted: the
// delete log line is written by the parent DELETE route through a gallery hook): flow:mggl-delete-one,
// flow:mggl-delete-raced, flow:mggl-storage-figure and inspect:mggl-log-lines (checks.md). The parent's delete is
// idempotent already, so the raced and figure checks are characterisation; the log line is new. Also SB-17: a
// registration under a chat message that does not exist.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { captureDaemonLog } from '../../test/test-support/jobs-capture'
import { mediaDir, paddedMp4, paddedPng, storedFiles } from '../../test/test-support/store-fixture'
import { registration } from './test-support/gallery-world'
import { bootGalleryWorld, SEED_TITLES, smallImage } from './test-support/gallery-world'

const CANARY = 'GALLERY-CANARY-7c2f'

test('MGGL-C-008.6 characterisation two deletes of one item in quick succession delete it once and neither answers an error', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-008.6')
  const item = await w.itemInChat(await w.chat(SEED_TITLES.B), smallImage())
  const answers = await Promise.all([w.daemon.client.deleteMedia(item.record.id), w.daemon.client.deleteMedia(item.record.id)])
  for (const answer of answers) assert.ok(answer.status >= 200 && answer.status < 300, `a delete answered ${answer.status} ${JSON.stringify(answer.body)}`)
  await w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === item.record.id, 'media.deleted')
  await w.daemon.client.summary()
  assert.equal(w.events.events.filter((e) => e.event === 'media.deleted' && e.data.id === item.record.id).length, 1, 'one media.deleted')
})

test('MGGL-C-008.7 characterisation deleting an item already deleted elsewhere answers without error', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-008.7')
  const item = await w.itemInChat(await w.chat(SEED_TITLES.B), smallImage())
  await w.daemon.client.deleteMedia(item.record.id)
  const again = await w.daemon.client.deleteMedia(item.record.id)
  assert.ok(again.status >= 200 && again.status < 300, `the second delete answered ${again.status} ${JSON.stringify(again.body)}`)
})

test('MGGL-C-008.5 MGGL-C-009.2 characterisation after a delete the storage summary is lower by the item’s size at once, before the sweep removes its file', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-008.5')
  const item = await w.itemInChat(await w.chat(SEED_TITLES.B), paddedPng(3000))
  const before = await w.daemon.client.summary()
  await w.daemon.client.deleteMedia(item.record.id)
  const after = await w.daemon.client.summary()
  assert.equal(before.body.total.bytes - after.body.total.bytes, item.record.bytes)
  assert.equal(existsSync(join(mediaDir(w.daemon), item.record.id)), true, 'the file is still on disk (the sweep has not run)')
})

test('MGGL-C-009.4 characterisation images of 1, 2 and 3 MB and a 10 MB video make the summary read 16 MB used by 4 items', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-009.4')
  const chat = await w.chat(SEED_TITLES.A)
  for (const file of [paddedPng(1_000_000, '1.png'), paddedPng(2_000_000, '2.png'), paddedPng(3_000_000, '3.png'), paddedMp4(10_000_000)]) await w.itemInChat(chat, file)
  const summary = await w.daemon.client.summary()
  assert.deepEqual({ bytes: summary.body.total.bytes, count: summary.body.total.count }, { bytes: 16_000_000, count: 4 })
})

test('MGGL-C-107 inspect:mggl-log-lines each confirmed delete writes one log line with media ID, origin kind and result, never prompt text', async (t) => {
  const w = await bootGalleryWorld(t, 'inspect:mggl-log-lines')
  const item = await w.itemInChat(await w.chat(SEED_TITLES.B), smallImage(), { prompt: `a fox ${CANARY}` })
  const capture = captureDaemonLog()
  t.after(() => capture.restore())
  await w.daemon.client.deleteMedia(item.record.id)
  capture.restore()
  const lines = capture.lines.filter((line) => line.includes(item.record.id))
  assert.equal(lines.length, 1, `one log line names the item, found ${JSON.stringify(lines)}`)
  assert.ok(lines[0]?.includes('chat'), `the line names the origin kind: ${lines[0]}`)
  assert.match(lines[0] ?? '', /\b(deleted|ok|done)\b/, 'and the result')
  assert.equal(capture.lines.some((line) => line.includes(CANARY)), false, 'no line holds prompt text')
})

test('SB-17 registering under a chat message that does not exist is refused invalid_input and leaves no file', async (t) => {
  const w = await bootGalleryWorld(t, 'SB-17')
  const chat = await w.chat(SEED_TITLES.B)
  const before = storedFiles(w.daemon)
  const answer = await w.daemon.client.register(smallImage(), registration({ kind: 'chat', conversation: chat, message: 'no-such-message' }))
  assert.deepEqual({ status: answer.status, category: answer.failure?.category }, { status: 400, category: 'invalid_input' })
  assert.deepEqual(storedFiles(w.daemon), before, 'no file is left under the media folder')
})
