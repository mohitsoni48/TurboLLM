// Importing a with-media export on the media host (plan section 5: the import route takes JSON or an archive, told by
// content; MGGL-C-106): contract:mggl-import-round-trip, contract:mggl-import-bounds,
// flow:mggl-import-all-or-nothing and inspect:mggl-log-lines (checks.md). Archives come from the fixtures generator,
// checked against the manifest, or are built small here; the multi-GiB files of the generator's `--large` set are not
// written (see the report for the halves left to QA).
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { captureDaemonLog, waitUntil } from '../../test/test-support/jobs-capture'
import { bootMediaDaemon } from '../../test/test-support/media-daemon'
import { restartMediaDaemon } from '../../test/test-support/forward-restart'
import { runOrphanSweep, sha256, storedFiles } from '../../test/test-support/store-fixture'
import { TestBackend } from '../../test/test-support/test-backend'
import { GalleryClient } from './test-support/gallery-client'
import { archiveOf, chatFileFor, type Described, galleryFixture, paddedVideoBytes, seededPng } from './test-support/gallery-fixtures'
import { GALLERY_VALUES } from './test-support/gallery-vectors'
import { at, bootGalleryWorld, type GalleryWorld, SEED_TITLES } from './test-support/gallery-world'
import { ImportGate } from './test-support/import-gate'
import { conversationIds, importedChatId, importTempFiles, notIncludedParts, postDeclaredSize } from './test-support/import-harness'
import { readArchive } from './test-support/export-archive'

const ZIP = 'application/zip'
const CANARY = 'GALLERY-CANARY-7c2f'
const MEDIA_MAX_BYTES = 2_147_483_648

async function importArchive(w: GalleryWorld, bytes: Buffer, what: string): Promise<string> {
  return importedChatId(await w.gallery.importFile(bytes, { contentType: ZIP }), what)
}

/** Chat B with two images and a video, with mode, prompt and created times, exported with media. */
async function exportedChat(w: GalleryWorld) {
  const chat = await w.chat(SEED_TITLES.B)
  const files = [
    { bytes: seededPng(1), filename: 'one.png', declaredType: 'image/png' },
    { bytes: seededPng(2), filename: 'two.png', declaredType: 'image/png' },
    { bytes: paddedVideoBytes(6000), filename: 'three.mp4', declaredType: 'video/mp4' },
  ]
  const originals = []
  for (const [n, file] of files.entries()) {
    originals.push(await w.itemInChat(chat, file, { mode: n === 2 ? 'text_to_video' : 'text_to_image', prompt: `prompt ${n + 1}`, createdAt: at(`2026-11-0${n + 1}T08:00:00Z`) }))
  }
  const address = await w.gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
  assert.equal(address.status, 200, `the with-media export address answered ${address.status} ${JSON.stringify(address.body).slice(0, 200)}`)
  const archive = await w.gallery.transfer(address.body.url)
  assert.equal(archive.status, 200)
  return { chat, originals, archive: archive.bytes }
}

test('MGGL-C-040.1 MGGL-C-040.2 MGGL-C-040.3 an exported chat imports as a new chat whose items read byte-identical under new IDs, with their mode, prompt and created time', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-040.1')
  const { originals, archive } = await exportedChat(w)
  const imported = await w.gallery.importFile(archive, { contentType: ZIP })
  const chat = importedChatId(imported, 'the import')
  assert.equal(imported.body.skipped, 0)

  const listed = await w.gallery.listingPages({ chat }).then((pages) => pages.flat())
  assert.equal(listed.length, 3, `three items listed under the imported chat, found ${listed.length}`)
  const originalIds = new Set(originals.map((o) => o.record.id))
  for (const item of listed) {
    assert.equal(originalIds.has(item.id), false, `${item.id} is a new media item`)
    assert.equal(item.chat?.id, chat, 'its origin is a message of the imported chat')
    assert.equal(item.origin.kind, 'chat')
  }
  const byPrompt = new Map(listed.map((item) => [item.prompt, item]))
  for (const original of originals) {
    const copy = byPrompt.get(original.record.prompt)
    assert.ok(copy, `an imported item with prompt ${original.record.prompt}`)
    assert.deepEqual({ mode: copy.mode, created_at: copy.created_at }, { mode: original.record.mode, created_at: original.record.created_at })
    const [a, b] = await Promise.all([w.daemon.client.mediaFile(copy.id), w.daemon.client.mediaFile(original.record.id)])
    assert.equal(sha256(a.bytes), sha256(b.bytes), 'byte-identical to the original')
  }
  for (const original of originals) assert.equal((await w.daemon.client.mediaRead(original.record.id)).body.deleted, undefined, 'the original is unchanged')
})

test('MGGL-C-040.5 MGGL-C-005.7 importing the same export twice yields two chats with six distinct items, each announced once on another subscriber', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-040.5')
  const { archive } = await exportedChat(w)
  const other = w.daemon.subscribe()
  await other.opened
  const first = await importArchive(w, archive, 'the first import')
  const second = await importArchive(w, archive, 'the second import')
  assert.notEqual(first, second)
  const ids = [...(await w.gallery.listedIds({ chat: first })), ...(await w.gallery.listedIds({ chat: second }))]
  assert.equal(new Set(ids).size, 6, `six distinct items, found ${ids.length}`)
  for (const id of ids) await other.waitFor((e) => e.event === 'media.added' && e.data.id === id, `media.added for ${id}`)
  const announced = other.events.filter((e) => e.event === 'media.added' && ids.includes(e.data.id as string))
  assert.equal(announced.length, 6, 'one media.added per imported item')
})

test('MGGL-C-040.4 deleting an imported chat removes its items; a fork made before keeps the item it shares', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-040.4')
  const { archive } = await exportedChat(w)
  const lone = await importArchive(w, archive, 'the first import')
  const loneIds = await w.gallery.listedIds({ chat: lone })
  await w.fixture.deleteChat(lone)
  const after = new Set(await w.gallery.listedIds())
  assert.deepEqual(loneIds.filter((id) => after.has(id)), [], 'rd-005: every item of the deleted imported chat leaves')

  const forked = await importArchive(w, archive, 'the second import')
  const items = await w.gallery.listingPages({ chat: forked }).then((pages) => pages.flat())
  const firstItem = [...items].sort((a, b) => a.created_at - b.created_at)[0]
  assert.ok(firstItem?.chat, 'the oldest imported item names its message')
  await w.fixture.fork(forked, firstItem.chat.message_id)
  await w.fixture.deleteChat(forked)
  const left = new Set(await w.gallery.listedIds())
  assert.deepEqual(items.map((i) => i.id).filter((id) => left.has(id)), [firstItem.id], 'rd-006: only the shared item stays')
})

test('MGGL-C-042.1 a file declared larger than value:mggl.import.max_bytes is refused too_large before it is read, and no chat is created', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-042.1')
  const before = conversationIds(w.daemon)
  const answer = await postDeclaredSize(w.daemon, '/api/v1/conversations/import', GALLERY_VALUES.importMaxBytes + 1, galleryFixture('export-three.turbollm-chat.zip').subarray(0, 4096), ZIP)
  const error = answer.body.error as { category?: string } | undefined
  assert.deepEqual(
    { status: answer.status, category: error?.category, max_bytes: answer.body.max_bytes, max_entries: answer.body.max_entries },
    { status: 413, category: 'too_large', max_bytes: GALLERY_VALUES.importMaxBytes, max_entries: GALLERY_VALUES.importMaxEntries },
  )
  assert.deepEqual(conversationIds(w.daemon), before, 'no chat is created')
  assert.deepEqual(importTempFiles(w.daemon), [], 'no temporary file is left')
})

test('MGGL-C-042.2 an archive whose directory declares entries unpacking past value:mggl.import.max_bytes is refused too_large, creating nothing', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-042.2')
  const declared = 1_610_612_736
  const described: Described[] = [1, 2, 3].map((n) => ({ name: `media/${n}.mp4`, bytes: paddedVideoBytes(4096), declared: { bytes: declared } }))
  const bomb = archiveOf(chatFileFor(described), described.map((d) => ({ name: d.name, data: d.bytes, method: 8, lieSize: declared })))
  const before = { chats: conversationIds(w.daemon), files: storedFiles(w.daemon) }
  const answer = await w.gallery.importFile(bomb, { contentType: ZIP })
  assert.deepEqual({ status: answer.status, category: answer.failure?.category }, { status: 413, category: 'too_large' })
  assert.deepEqual({ chats: conversationIds(w.daemon), files: storedFiles(w.daemon) }, before, 'no chat and no media item')
  assert.equal(w.events.events.filter((e) => e.event === 'media.added').length, 0, 'no media.added')
})

test('MGGL-C-042.3 an archive with more than value:mggl.import.max_entries entries is refused too_large', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-042.3')
  const before = conversationIds(w.daemon)
  const answer = await w.gallery.importFile(galleryFixture('import-too-many-entries.turbollm-chat.zip'), { contentType: ZIP })
  assert.deepEqual({ status: answer.status, category: answer.failure?.category }, { status: 413, category: 'too_large' })
  assert.deepEqual(conversationIds(w.daemon), before)
  assert.deepEqual(storedFiles(w.daemon), [])
})

test('MGGL-C-042.4 entries named with a parent-folder or absolute path write no file outside storage and are left out', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-042.4')
  const watched = [w.daemon.dataDir, dirname(w.daemon.dataDir), tmpdir(), '/']
  const listedBefore = watched.map((dir) => (existsSync(dir) ? readdirSync(dir) : []))
  const answer = await w.gallery.importFile(galleryFixture('import-outside-names.turbollm-chat.zip'), { contentType: ZIP })
  const chat = importedChatId(answer, 'the import')
  assert.equal(answer.body.skipped, 2)
  assert.equal((await w.gallery.listedIds({ chat })).length, 1, 'the one valid item imports')
  for (const [i, dir] of watched.entries()) {
    const added = (existsSync(dir) ? readdirSync(dir) : []).filter((name) => !listedBefore[i]?.includes(name))
    assert.deepEqual(added.filter((name) => name === 'escape.png' || name === 'abs.png'), [], `nothing written in ${dir}`)
  }
  assert.equal(notIncludedParts(w.daemon, chat).length, 2, 'each left-out item shows a not-included placeholder')
})

test('MGGL-C-042.5 a media entry holding text is left out, the other two import, skipped 1', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-042.5')
  const answer = await w.gallery.importFile(galleryFixture('import-text-entry.turbollm-chat.zip'), { contentType: ZIP })
  const chat = importedChatId(answer, 'the import')
  assert.equal(answer.body.skipped, 1)
  assert.equal((await w.gallery.listedIds({ chat })).length, 2)
})

test('MGGL-C-042.6 an entry no message refers to creates no media item', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-042.6')
  const answer = await w.gallery.importFile(galleryFixture('import-unreferenced.turbollm-chat.zip'), { contentType: ZIP })
  const chat = importedChatId(answer, 'the import')
  assert.equal((await w.gallery.listedIds({ chat })).length, 1)
  assert.equal(storedFiles(w.daemon).length, 1, 'one stored file in all')
})

test('MGGL-C-042.7 an archive with no chat file is refused invalid, whatever content type it is sent with', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-042.7')
  const bytes = galleryFixture('import-no-chat.turbollm-chat.zip')
  const before = conversationIds(w.daemon)
  for (const contentType of [ZIP, 'application/json']) {
    const answer = await w.gallery.importFile(bytes, { contentType })
    assert.deepEqual({ status: answer.status, category: answer.failure?.category }, { status: 400, category: 'invalid' }, `sent as ${contentType}`)
  }
  assert.deepEqual(conversationIds(w.daemon), before)
  assert.deepEqual(storedFiles(w.daemon), [])
})

test('MGGL-C-042.8 a media entry declaring value:mgen.media.max_bytes plus one is left out and counted; the valid image imports', async (t) => {
  // The at-limit half (an entry of exactly 2 GiB imports) needs a 2 GiB file and is left to the --large set.
  const w = await bootGalleryWorld(t, 'MGGL-C-042.8')
  const over = paddedVideoBytes(4096)
  const described: Described[] = [
    { name: 'media/1.mp4', bytes: over, declared: { bytes: MEDIA_MAX_BYTES + 1 } },
    { name: 'media/2.png', bytes: seededPng(5) },
  ]
  const archive = archiveOf(chatFileFor(described), [
    { name: 'media/1.mp4', data: over, method: 8, lieSize: MEDIA_MAX_BYTES + 1 },
    { name: 'media/2.png', data: seededPng(5), method: 0 },
  ])
  const answer = await w.gallery.importFile(archive, { contentType: ZIP })
  const chat = importedChatId(answer, 'the import')
  assert.equal(answer.body.skipped, 1)
  assert.equal((await w.gallery.listedIds({ chat })).length, 1)
})

test('MGGL-C-042.9 an entry whose bytes differ from its described hash creates no item, shows a not-included placeholder and skipped 1, and the rest import', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-042.9')
  const answer = await w.gallery.importFile(galleryFixture('import-hash-mismatch.turbollm-chat.zip'), { contentType: ZIP })
  const chat = importedChatId(answer, 'the import')
  assert.equal(answer.body.skipped, 1)
  const ids = await w.gallery.listedIds({ chat })
  assert.equal(ids.length, 2)
  assert.equal(w.events.events.filter((e) => e.event === 'media.added').length <= 2, true, 'no media.added for the mismatched entry')
  assert.equal(w.events.events.filter((e) => e.event === 'media.deleted').length, 0, 'and nothing registered then removed')
  assert.deepEqual(notIncludedParts(w.daemon, chat).map((p) => p.prompt), ['fixture prompt 2'])
  const control = await w.gallery.importFile(galleryFixture('export-three.turbollm-chat.zip'), { contentType: ZIP })
  assert.equal((await w.gallery.listedIds({ chat: importedChatId(control, 'the control import') })).length, 3, 'the unaltered export imports three')
})

test('MGGL-C-043.2 after TurboLLM stops mid-import and starts again, no chat, media item or partial file of that import exists', async (t) => {
  // TSUP-C-012.1: the import hold on the gallery boot seam orders the stop against the import, so in every run the
  // stop begins while the import is unfinished and the import cannot write its chat before the store is closed.
  const gate = new ImportGate()
  const first = await bootMediaDaemon({ backends: { test: new TestBackend() }, gallery: { importHold: gate } })
  const running = { restarted: false }
  t.after(() => (running.restarted ? undefined : first.stop()))
  const events = first.subscribe()
  await events.opened
  const chatsBefore = conversationIds(first)
  const described: Described[] = Array.from({ length: 200 }, (_, n) => ({ name: `media/${n + 1}.png`, bytes: seededPng(1000 + n) }))
  const archive = archiveOf(chatFileFor(described), described.map((d) => ({ name: d.name, data: d.bytes, method: 0 })))
  const order: string[] = []
  const answerSettled = () => order.push('answer settled')
  const pending = GalleryClient.owner(first.origin)
    .importFile(archive, { contentType: ZIP })
    .then(answerSettled, answerSettled)
  await gate.reached()
  await events.waitFor((e) => e.event === 'media.added', 'the first imported item registered')
  order.push('hold reached')

  assert.equal(order.includes('answer settled'), false, 'TSUP-C-012.1 control: the import is unfinished when the stop begins')
  const stopping = first.stop()
  order.push('stop begun')
  gate.holdLaterItemsUntil(stopping)
  gate.release()
  order.push('hold released')
  await waitUntil(() => order.includes('answer settled'), 'the stopped import to answer')
  await pending
  await stopping
  await waitUntil(() => importTempFiles(first).length === 0, 'the stopped daemon’s import to remove its upload')
  assert.deepEqual(order, ['hold reached', 'stop begun', 'hold released', 'answer settled'], 'TSUP-C-012.1 the recorded order')

  running.restarted = true
  const second = await restartMediaDaemon(first)
  t.after(() => second.stop())
  await runOrphanSweep(second, 0)
  assert.deepEqual(conversationIds(second), chatsBefore, 'no chat of that import')
  assert.deepEqual((await GalleryClient.owner(second.origin).listedIds()).length, 0, 'no media item of that import')
  assert.deepEqual(storedFiles(second), [], 'no stored file')
  assert.deepEqual(importTempFiles(second), [], 'no partial import file')
  assert.ok(readArchive(archive).length === 201, 'the archive held all 200 entries (control)')
})

test('MGGL-C-106 inspect:mggl-log-lines an import writes one log line with the new chat ID, count, skipped, bytes and outcome, never prompt text', async (t) => {
  const w = await bootGalleryWorld(t, 'inspect:mggl-log-lines')
  const described: Described[] = [1, 2].map((n) => ({ name: `media/${n}.png`, bytes: seededPng(n), prompt: `secret ${CANARY} ${n}` }))
  const archive = archiveOf(chatFileFor(described), described.map((d) => ({ name: d.name, data: d.bytes, method: 0 })))
  const capture = captureDaemonLog()
  t.after(() => capture.restore())
  const answer = await w.gallery.importFile(archive, { contentType: ZIP })
  capture.restore()
  const chat = importedChatId(answer, 'the import')
  const lines = capture.lines.filter((line) => line.includes(chat))
  assert.equal(lines.length, 1, `one log line names the new chat, found ${JSON.stringify(lines)}`)
  const bytes = described.reduce((sum, d) => sum + d.bytes.length, 0)
  for (const part of ['2', '0', String(bytes)]) assert.ok(lines[0]?.includes(part), `the line holds ${part}: ${lines[0]}`)
  assert.equal(capture.lines.some((line) => line.includes(CANARY)), false, 'no line holds prompt text')
})
