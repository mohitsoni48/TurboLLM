// Chat export with and without generated media on the media host (plan section 5: the export plan, the export address
// and its transfer, and the existing text-only export route; MGGL-C-105): contract:mggl-export-plan,
// contract:mggl-export-text-only, inspect:mggl-export-archive, flow:mggl-export-snapshot, flow:mggl-export-limits,
// contract:mggl-permission-denied and inspect:mggl-log-lines (checks.md). An export is read back by value with the
// archive reader (export-archive.ts), never by trusting the daemon's own description of it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { AttachmentStore } from '../../../chat/attachments'
import { captureDaemonLog } from '../../test/test-support/jobs-capture'
import { IngressCaller } from '../../test/test-support/store-access'
import { assertPermissionDenied } from '../../test/test-support/store-credentials'
import { mediaDir, paddedPng, sha256 } from '../../test/test-support/store-fixture'
import { GalleryClient } from './test-support/gallery-client'
import { CHAT_ENTRY, type ChatFile, descriptionsOf, inspectExport, sha256Hex } from './test-support/export-archive'
import { seededPng } from './test-support/gallery-fixtures'
import { galleryFixtureBytes, GALLERY_VALUES } from './test-support/gallery-vectors'
import { at, bootGalleryWorld, type GalleryWorld, SEED_TITLES, smallImage } from './test-support/gallery-world'

const PROMPT_IMAGE = { bytes: galleryFixtureBytes('image-2048x1024.png'), filename: 'image-2048x1024.png', declaredType: 'image/png' }
const CANARY = 'GALLERY-CANARY-7c2f'
const PNG_BASE64_SIGNATURE = 'iVBORw0KGgo'

function seeded(seed: number) {
  return { bytes: seededPng(seed), filename: `seed-${seed}.png`, declaredType: 'image/png' }
}

/** The with-media export of `conversationId`, through its export address. */
async function exportWithMedia(w: GalleryWorld, conversationId: string, tz = 'UTC') {
  const address = await w.gallery.exportAddress(conversationId, { include_media: true, tz })
  assert.equal(address.status, 200, `the with-media export address answered ${address.status} ${JSON.stringify(address.body).slice(0, 300)}`)
  const file = await w.gallery.transfer(address.body.url)
  assert.equal(file.status, 200, `the export transfer answered ${file.status}`)
  return file
}

/** A time zone whose local date today differs from the UTC date (SB-21): one of +14 h and −11 h always does. */
function zoneOffTheUtcDate(): { tz: string; localDate: string } {
  const utc = new Date().toISOString().slice(0, 10)
  for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    if (localDate !== utc) return { tz, localDate }
  }
  throw new Error('no zone found whose date differs from the UTC date')
}

test('MGGL-C-030.2 the export plan of a chat with two 3 MB images counts 2 files and their bytes, and allows the export', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-030.2')
  const chat = await w.chat(SEED_TITLES.B)
  await w.itemInChat(chat, paddedPng(3_000_000, 'a.png'))
  await w.itemInChat(chat, paddedPng(3_000_001, 'b.png'))
  const plan = await w.gallery.exportPlan(chat)
  assert.equal(plan.status, 200, `the export plan answered ${plan.status} ${JSON.stringify(plan.body).slice(0, 200)}`)
  assert.deepEqual({ files: plan.body.files, bytes: plan.body.bytes, entries: plan.body.entries, decision: plan.body.decision }, { files: 2, bytes: 6_000_001, entries: 3, decision: 'allowed' })
  assert.ok(typeof plan.body.archive_bytes === 'number' && plan.body.archive_bytes > 6_000_001, 'the exact archive size is computed before anything is sent')
})

test('MGGL-C-030.3 the export plan of a chat with no generated media answers no_media with no files', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-030.3')
  const chat = await w.chat('Plain talk')
  w.fixture.question(chat, 'hello')
  const plan = await w.gallery.exportPlan(chat)
  assert.equal(plan.status, 200, `the export plan answered ${plan.status}`)
  assert.deepEqual({ files: plan.body.files, bytes: plan.body.bytes, decision: plan.body.decision }, { files: 0, bytes: 0, decision: 'no_media' })
})

test('MGGL-C-030.4 the export plan counts only the item on the shown branch, not one on a regenerated-away branch', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-030.4')
  const chat = await w.chat(SEED_TITLES.A)
  w.fixture.question(chat, 'draw a fox')
  const away = await w.itemInChat(chat, paddedPng(5000, 'away.png'))
  w.daemon.deps.db.deactivateMessage(away.message?.message ?? '')
  const shownMessage = w.daemon.deps.db.addMessage(chat, 'assistant', 'second version', { variantGroup: away.message?.message }).id
  const shown = await w.itemOnMessage({ conversation: chat, message: shownMessage }, paddedPng(7000, 'shown.png'))
  const plan = await w.gallery.exportPlan(chat)
  assert.equal(plan.status, 200, `the export plan answered ${plan.status}`)
  assert.deepEqual({ files: plan.body.files, bytes: plan.body.bytes }, { files: 1, bytes: shown.record.bytes })
})

test('MGGL-C-031.1 MGGL-C-031.2 a default export of a chat with generated media holds no file bytes and describes each item in its message', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-031.1')
  const chat = await w.chat(SEED_TITLES.B)
  w.fixture.question(chat, 'draw a fox')
  const item = await w.itemInChat(chat, PROMPT_IMAGE, { mode: 'text_to_image', prompt: 'a red fox in snow', createdAt: at('2026-12-21T09:05:07Z') })
  const file = await w.gallery.textExport(chat)
  assert.equal(file.status, 200)
  assert.match(file.headers.get('content-disposition') ?? '', /\.turbollm-chat\.json"?$/)
  const text = file.bytes.toString('utf8')
  assert.ok(!text.includes(PNG_BASE64_SIGNATURE) && !text.includes('data:image'), 'no encoded image bytes')
  const exported = JSON.parse(text) as ChatFile
  assert.equal(exported.files_included, false)
  const described = descriptionsOf(exported)
  assert.equal(described.length, 1, `one media description, found ${JSON.stringify(described)}`)
  assert.deepEqual(described[0]?.description, { type: 'image', mode: 'text_to_image', prompt: 'a red fox in snow', created: '2026-12-21T09:05:07.000Z' })
  assert.equal(exported.messages[described[0]?.message ?? -1]?.role, 'assistant', `described on the message of ${item.record.id}`)
})

test('MGGL-C-031.3 characterisation a chat without generated media exports the same snapshot as before this feature', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-031.3')
  const chat = await w.chat('Plain talk')
  w.fixture.question(chat, 'hello there')
  w.daemon.deps.db.addMessage(chat, 'assistant', 'general kenobi')
  const file = await w.gallery.textExport(chat)
  assert.equal(file.status, 200)
  const exported = JSON.parse(file.bytes.toString('utf8')) as Record<string, unknown> & ChatFile
  assert.deepEqual(Object.keys(exported).sort(), ['chat_id', 'exported_at', 'files_included', 'format', 'messages', 'model', 'persona', 'settings_snapshot', 'title', 'turbollm_version'])
  assert.deepEqual(
    exported.messages.map((m) => ({ ...m, ts: typeof m.ts })),
    [
      { role: 'user', content: 'hello there', ts: 'string' },
      { role: 'assistant', content: 'general kenobi', ts: 'string' },
    ],
  )
  assert.deepEqual({ format: exported.format, chat_id: exported.chat_id, title: exported.title, files_included: exported.files_included }, { format: 'export', chat_id: chat, title: 'Plain talk', files_included: false })
})

test('MGGL-C-032.1 MGGL-C-032.2 a with-media export of three items is one uncompressed archive, chat file first, exact length, each media file byte-identical', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-032.1')
  const chat = await w.chat(SEED_TITLES.B)
  const items = [await w.itemInChat(chat, PROMPT_IMAGE), await w.itemInChat(chat, seeded(1)), await w.itemInChat(chat, seeded(2))]
  const plan = await w.gallery.exportPlan(chat)
  const file = await exportWithMedia(w, chat)

  assert.equal(Number(file.headers.get('content-length')), file.bytes.length, 'the response states the exact archive size')
  assert.equal(file.bytes.length, plan.body.archive_bytes, 'the plan computed that size before sending')
  const archive = inspectExport(file.bytes)
  assert.deepEqual({ form: archive.form, first: archive.firstEntry, compressed: archive.compressed, files_included: archive.chat.files_included }, { form: 'media', first: CHAT_ENTRY, compressed: false, files_included: 'generated_media' })
  assert.equal(archive.entries.length, 3, `three media files, found ${archive.entries.map((e) => e.name).join(', ')}`)
  const stored = items.map((item) => sha256(readFileSync(join(mediaDir(w.daemon), item.record.id))))
  assert.deepEqual(archive.entries.map((e) => e.sha256).sort(), stored.sort(), 'byte-identical to the stored files, metadata included')
  for (const { description } of descriptionsOf(archive.chat)) {
    const entry = archive.entries.find((e) => e.name === description.entry)
    assert.ok(entry, `the description names entry ${description.entry}`)
    assert.deepEqual({ bytes: description.bytes, sha256: description.sha256 }, { bytes: entry.data.length, sha256: sha256Hex(entry.data) })
  }
})

test('MGGL-C-032.3 MGGL-C-032.4 a with-media export leaves out uploaded attachments, voice clips and code tool files, and strips their references', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-032.3')
  const chat = await w.chat(SEED_TITLES.A)
  const upload = seededPng(91)
  const [uploadRef] = await new AttachmentStore(w.daemon.dataDir).save([`data:image/png;base64,${upload.toString('base64')}`])
  const voice = Buffer.from('OggS-voice-clip-bytes-of-the-test')
  const db = w.daemon.deps.db
  db.addMessage(chat, 'user', 'make this a painting', { attachments: [uploadRef ?? ''] })
  const output = await w.itemInChat(chat, seeded(92), { mode: 'image_to_image', prompt: 'a painting' })
  const spoken = db.addMessage(chat, 'user', '', { attachments: [`data:audio/ogg;base64,${voice.toString('base64')}`] })
  db.setMessageTranscript(spoken.id, 'say it aloud')
  const toolFile = seededPng(93)
  const [toolRef] = await new AttachmentStore(w.daemon.dataDir).save([`data:image/png;base64,${toolFile.toString('base64')}`])
  db.addMessage(chat, 'assistant', 'ran code', {
    attachments: [toolRef ?? ''],
    toolCalls: [{ id: 'call-1', name: 'run_python', args: { code: 'plot()' }, result: 'ok', files: [toolRef ?? ''], outputs: [{ name: 'plot.png', file: toolRef ?? '', size: toolFile.length }] }],
  })

  const file = await exportWithMedia(w, chat)
  const archive = inspectExport(file.bytes)
  assert.deepEqual(archive.entries.map((e) => e.sha256), [sha256(seededPng(92))], 'only the generated output is written')
  for (const [what, bytes] of [['the uploaded image', upload], ['the voice clip', voice], ['the code tool file', toolFile]] as const) {
    assert.equal(file.bytes.includes(bytes), false, `${what} is not in the export`)
    assert.equal(file.bytes.includes(Buffer.from(bytes.toString('base64').slice(0, 40))), false, `${what} is not in the export encoded`)
  }
  const call = archive.chat.messages.flatMap((m) => m.tool_calls ?? [])[0] ?? {}
  assert.deepEqual({ files: call.files, outputs: call.outputs }, { files: undefined, outputs: undefined }, 'the tool call’s file references are stripped')
  assert.ok(archive.chat.messages.some((m) => m.transcript === 'say it aloud'), 'the voice message keeps its words')
  assert.equal(descriptionsOf(archive.chat).length, 1, `one description, for ${output.record.id}`)
})

test('MGGL-C-032.5 a deleted item of the chat has no file in the export and is described as deleted', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-032.5')
  const chat = await w.chat(SEED_TITLES.B)
  await w.itemInChat(chat, seeded(1))
  const gone = await w.itemInChat(chat, seeded(2), { mode: 'text_to_image', prompt: 'the lost one' })
  await w.daemon.client.deleteMedia(gone.record.id)
  const archive = inspectExport((await exportWithMedia(w, chat)).bytes)
  assert.deepEqual(archive.entries.map((e) => e.sha256), [sha256(seededPng(1))])
  const deleted = descriptionsOf(archive.chat).filter(({ description }) => description.deleted)
  assert.deepEqual(deleted.map(({ description }) => ({ prompt: description.prompt, entry: description.entry })), [{ prompt: 'the lost one', entry: undefined }])
})

test('MGGL-C-032.6 an item referenced only on a branch not shown has no file and no description in the export', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-032.6')
  const chat = await w.chat(SEED_TITLES.A)
  w.fixture.question(chat, 'draw a fox')
  const away = await w.itemInChat(chat, seeded(1), { prompt: 'hidden fox' })
  w.daemon.deps.db.deactivateMessage(away.message?.message ?? '')
  const shownMessage = w.daemon.deps.db.addMessage(chat, 'assistant', 'second version', { variantGroup: away.message?.message }).id
  await w.itemOnMessage({ conversation: chat, message: shownMessage }, seeded(2), { prompt: 'shown fox' })
  const archive = inspectExport((await exportWithMedia(w, chat)).bytes)
  assert.deepEqual(archive.entries.map((e) => e.sha256), [sha256(seededPng(2))])
  assert.deepEqual(descriptionsOf(archive.chat).map(({ description }) => description.prompt), ['shown fox'])
})

test('MGGL-C-032.7 a with-media export of a fork sharing two items with its source and holding one of its own holds three media files', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-032.7')
  const source = await w.chat('Owl notes')
  await w.itemInChat(source, seeded(1))
  const second = await w.itemInChat(source, seeded(2))
  const fork = await w.fixture.fork(source, second.message?.message ?? '')
  await w.itemInChat(fork, seeded(3))
  const archive = inspectExport((await exportWithMedia(w, fork)).bytes)
  assert.deepEqual(archive.entries.map((e) => e.sha256).sort(), [1, 2, 3].map((n) => sha256(seededPng(n))).sort())
})

test('MGGL-C-034.1 a chat with one done item and one running job exports with one media file', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-034.1')
  const chat = await w.chat(SEED_TITLES.B)
  const done = await w.itemInChat(chat, seeded(1))
  w.backend.next({ holdBeforeStep: 0 })
  const anchor = w.fixture.answer(chat)
  const submitted = await w.daemon.client.submit({ mode: 'text_to_image', prompt: 'still running', origin: { kind: 'chat', ...anchor } })
  assert.ok(submitted.status < 300, `the held job was submitted (${submitted.status})`)
  await w.fixture.reply(chat, { jobIds: [submitted.body.id] })
  await w.backend.waitForAccepted(1)

  const archive = inspectExport((await exportWithMedia(w, chat)).bytes)
  assert.deepEqual(archive.entries.map((e) => e.sha256), [sha256(seededPng(1))], `only ${done.record.id}`)
  w.backend.release(submitted.body.id)
})

test('MGGL-C-034.2 deleting an item while its chat’s export streams yields an archive that opens, holding the item whole or only describing it', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-034.2')
  const chat = await w.chat(SEED_TITLES.B)
  const big = 8 * 1024 * 1024
  const items = [await w.itemInChat(chat, paddedPng(big, 'one.png')), await w.itemInChat(chat, paddedPng(big + 1, 'two.png')), await w.itemInChat(chat, paddedPng(big + 2, 'three.png'))]
  const address = await w.gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
  assert.equal(address.status, 200, `the with-media export address answered ${address.status}`)
  const response = await w.gallery.transferResponse(address.body.url)
  assert.equal(response.status, 200)
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  const chunks: Uint8Array[] = []
  const first = await reader.read()
  if (first.value) chunks.push(first.value)
  const victim = items[2]?.record.id ?? ''
  const victimHash = sha256(readFileSync(join(mediaDir(w.daemon), victim)))
  await w.daemon.client.deleteMedia(victim)
  for (let next = await reader.read(); !next.done; next = await reader.read()) chunks.push(next.value)

  const archive = inspectExport(Buffer.concat(chunks))
  const whole = archive.entries.some((e) => e.sha256 === victimHash)
  const describedDeleted = descriptionsOf(archive.chat).some(({ description }) => description.deleted && description.bytes === undefined)
  assert.ok(whole !== describedDeleted, `the deleted item is either whole (${whole}) or a deleted description (${describedDeleted}), exactly one`)
  for (const { description } of descriptionsOf(archive.chat)) {
    if (description.entry) assert.ok(archive.entries.some((e) => e.name === description.entry && e.sha256 === description.sha256), `entry ${description.entry} is whole`)
  }
})

test('MGGL-C-036.3 MGGL-C-036.4 a chat with more items than value:mggl.import.max_entries allows is refused too_large with media, and exports text-only without', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-036.3')
  const chat = await w.chat('Many pictures')
  const ids: string[] = []
  for (let n = 0; n < GALLERY_VALUES.importMaxEntries; n++) ids.push((await w.apiItem(smallImage())).record.id)
  await w.fixture.reply(chat, { mediaIds: ids })

  const plan = await w.gallery.exportPlan(chat)
  assert.equal(plan.status, 200, `the export plan answered ${plan.status}`)
  assert.deepEqual({ entries: plan.body.entries, decision: plan.body.decision }, { entries: GALLERY_VALUES.importMaxEntries + 1, decision: 'too_large' })
  const refused = await w.gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
  assert.deepEqual({ status: refused.status, category: refused.failure?.category, url: refused.body.url }, { status: 413, category: 'too_large', url: undefined })
  const text = await w.gallery.exportAddress(chat, { include_media: false, tz: 'UTC' })
  assert.equal(text.status, 200, `the text-only export address answered ${text.status}`)
  const file = await w.gallery.transfer(text.body.url)
  assert.equal(inspectExport(file.bytes).form, 'text')
})

test('MGGL-C-010.2 a remote credential without media:generate is refused the with-media export and still exports text-only', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-010.2')
  const chat = await w.chat(SEED_TITLES.B)
  const item = await w.itemInChat(chat, seeded(1))
  const remote = IngressCaller.open(w.daemon, ['models:use'])
  t.after(() => remote.close())
  const browser = GalleryClient.ingress(remote)
  const refused = await browser.exportAddress(chat, { include_media: true, tz: 'UTC' })
  assertPermissionDenied(refused, 'media:generate', 'the with-media export')
  const text = await browser.exportAddress(chat, { include_media: false, tz: 'UTC' })
  assert.equal(text.status, 200, `the text-only export address answered ${text.status} ${JSON.stringify(text.body).slice(0, 200)}`)
  const file = await browser.transfer(text.body.url)
  assert.equal(file.status, 200)
  assert.equal(file.bytes.includes(seededPng(1)), false, `no bytes of ${item.record.id}`)
})

test('MGGL-W-002.4 SB-21 a with-media export is named by value:mggl.export.name with the local date of the time zone the page sends', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-W-002.4')
  const chat = await w.chat(SEED_TITLES.B)
  await w.itemInChat(chat, seeded(1))
  const { tz, localDate } = zoneOffTheUtcDate()
  const file = await exportWithMedia(w, chat, tz)
  assert.match(file.headers.get('content-disposition') ?? '', new RegExp(`^attachment; filename="Trip-ideas-${localDate}\\.turbollm-chat\\.zip"`))
})

test('SB-21 a text-only export is named with the local date of the time zone the page sends, not the UTC date', async (t) => {
  const w = await bootGalleryWorld(t, 'SB-21')
  const chat = await w.chat(SEED_TITLES.B)
  w.fixture.question(chat, 'hello')
  const { tz, localDate } = zoneOffTheUtcDate()
  const address = await w.gallery.exportAddress(chat, { include_media: false, tz })
  assert.equal(address.status, 200, `the text-only export address answered ${address.status}`)
  const file = await w.gallery.transfer(address.body.url)
  assert.match(file.headers.get('content-disposition') ?? '', new RegExp(`filename="Trip-ideas-${localDate}\\.turbollm-chat\\.json"`))
})

test('MGGL-C-105 inspect:mggl-log-lines each export writes one log line with chat ID, form, item count, bytes and outcome, never prompt text', async (t) => {
  const w = await bootGalleryWorld(t, 'inspect:mggl-log-lines')
  const chat = await w.chat(SEED_TITLES.B)
  const items = [await w.itemInChat(chat, seeded(1), { prompt: `a fox ${CANARY}` }), await w.itemInChat(chat, seeded(2), { prompt: `an owl ${CANARY}` })]
  const capture = captureDaemonLog()
  t.after(() => capture.restore())
  await exportWithMedia(w, chat)
  capture.restore()
  const total = items.reduce((sum, item) => sum + item.record.bytes, 0)
  const lines = capture.lines.filter((line) => line.includes(chat))
  assert.equal(lines.length, 1, `one log line names the chat, found ${JSON.stringify(lines)}`)
  for (const part of ['media', '2', String(total)]) assert.ok(lines[0]?.includes(part), `the line names ${part}: ${lines[0]}`)
  assert.match(lines[0] ?? '', /\b(ok|done|complete|completed|succeeded)\b/, 'and its outcome')
  assert.equal(capture.lines.some((line) => line.includes(CANARY)), false, 'no log line holds prompt text')
})
