// The daemon half of the gallery listing (plan section 5: `GET /api/v1/media-generation/gallery/items`, the item route,
// the chat re-resolve and the chat filter options) on a real daemon: flow:mggl-list-order-and-origins,
// flow:mggl-tile-marks, flow:mggl-open-in-chat, flow:mggl-shared-item-chat, flow:mggl-delete-one,
// flow:mggl-delete-shared-and-api, contract:mggl-permission-denied and flow:mggl-web-addresses (checks.md). The page
// shows what these answers carry: the record, the item's chat with its referencing message and branch path, the
// referencing-chat count and the origin label (MGGL-C-101).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { SqlDb } from '../../../chat/store/sqlite-adapter'
import type { MediaDaemon } from '../../test/test-support/media-daemon'
import { IngressCaller } from '../../test/test-support/store-access'
import { assertPermissionDenied } from '../../test/test-support/store-credentials'
import { specStrings } from '../../test/test-support/vectors'
import { GalleryClient } from './test-support/gallery-client'
import { bootGalleryWorld, SEED_TITLES, smallImage, smallVideo } from './test-support/gallery-world'

const TWO_SECOND_VIDEO = {
  bytes: readFileSync(fileURLToPath(new URL('../../test/fixtures/video-16x8-2s.mp4', import.meta.url))),
  filename: 'video-16x8-2s.mp4',
  declaredType: 'video/mp4',
}
const BASE = Date.UTC(2026, 11, 1, 10, 0, 0)
const MINUTE = 60_000

/** Sets a chat's updated time, as the checks' seeder records it ("at least 1 s apart", fork and branch seeding). */
function setUpdated(daemon: MediaDaemon, conversationId: string, at: number): void {
  const db = (daemon.deps.db as unknown as { db: SqlDb }).db
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(new Date(at).toISOString(), conversationId)
}

async function chatTitle(world: { fixture: { readChat(id: string): Promise<{ body: unknown }> } }, id: string): Promise<string> {
  return ((await world.fixture.readChat(id)).body as { title: string }).title
}

test('MGGL-C-001.3 with no media items the gallery listing holds no item', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-001.3')
  await w.chat(SEED_TITLES.A)
  const page = await w.gallery.listing()
  assert.equal(page.status, 200, `the gallery listing answered ${page.status} ${JSON.stringify(page.body).slice(0, 200)}`)
  assert.deepEqual({ items: page.body.items, next_cursor: page.body.next_cursor }, { items: [], next_cursor: null })
})

test("MGGL-C-001.1 items from chat A and then chat B list chat B's first, newest first, each once", async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-001.1')
  const a = await w.chat(SEED_TITLES.A)
  const b = await w.chat(SEED_TITLES.B)
  const a1 = await w.itemInChat(a, smallImage(), { createdAt: BASE })
  const a2 = await w.itemInChat(a, smallVideo(), { createdAt: BASE + MINUTE })
  const b1 = await w.itemInChat(b, smallImage(2000), { createdAt: BASE + 2 * MINUTE })
  const b2 = await w.itemInChat(b, smallVideo(5000), { createdAt: BASE + 3 * MINUTE })
  const p1 = await w.apiItem(smallImage(3000), { createdAt: BASE + 4 * MINUTE })

  const listed = await w.gallery.listedIds()
  assert.deepEqual(listed, [p1, b2, b1, a2, a1].map((item) => item.record.id), 'newest first: p1, b2, b1, a2, a1')
})

test('MGGL-C-001.4 an item made through the API carries the api origin label and no chat; a chat item carries its chat and no label', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-001.4')
  const b = await w.chat(SEED_TITLES.B)
  const b1 = await w.itemInChat(b, smallImage())
  const p1 = await w.apiItem(smallImage(2000))

  const api = await w.gallery.listedItem(p1.record.id)
  assert.deepEqual({ label: api.origin_label, chat: api.chat }, { label: { origin_key: 'mggl.origin.api', origin_params: {} }, chat: null })
  const chatItem = await w.gallery.listedItem(b1.record.id)
  assert.equal(chatItem.origin_label, null, 'a chat item shows no origin label')
  assert.equal(chatItem.chat?.title, SEED_TITLES.B)
})

test('MGGL-C-001.2 a video item lists its type and duration, an image item its type and no duration (what the tile marks read)', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-001.2')
  const a = await w.chat(SEED_TITLES.A)
  const image = await w.itemInChat(a, smallImage())
  const video = await w.itemInChat(a, TWO_SECOND_VIDEO)

  const listedVideo = await w.gallery.listedItem(video.record.id)
  const listedImage = await w.gallery.listedItem(image.record.id)
  assert.match(listedVideo.media_type, /^video\//)
  assert.equal(listedVideo.duration_s, 2, 'the video lists its 2 second duration')
  assert.match(listedImage.media_type, /^image\//)
  assert.equal(listedImage.duration_s, null, 'an image lists no duration')
})

test('MGGL-C-002.2 the chat filter offers only chats with a listed item, most recently updated first (SF-15)', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-002.2')
  const a = await w.chat(SEED_TITLES.A)
  const b = await w.chat(SEED_TITLES.B)
  await w.chat('No media here')
  await w.itemInChat(a, smallImage())
  await w.itemInChat(b, smallImage(2000))
  setUpdated(w.daemon, a, BASE + 2 * MINUTE)
  setUpdated(w.daemon, b, BASE + MINUTE)

  const options = await w.gallery.chatOptions()
  assert.equal(options.status, 200, `chat options answered ${options.status}`)
  assert.deepEqual(options.body.chats, [
    { id: a, title: SEED_TITLES.A },
    { id: b, title: SEED_TITLES.B },
  ])
})

test("MGGL-C-006.4 an item shared by its source chat and two forks is named by the source while its origin message exists, then by the more recently updated fork", async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-006.4')
  const s = await w.chat('Owl notes')
  w.fixture.question(s, 'draw an owl')
  const s1 = await w.itemInChat(s, smallImage())
  const m2 = s1.message?.message ?? ''
  const f1 = await w.fixture.fork(s, m2)
  const f2 = await w.fixture.fork(s, m2)
  setUpdated(w.daemon, s, BASE)
  setUpdated(w.daemon, f1, BASE + MINUTE)
  setUpdated(w.daemon, f2, BASE + 2 * MINUTE)

  const before = await w.gallery.listedItem(s1.record.id)
  assert.deepEqual({ id: before.chat?.id, title: before.chat?.title, message: before.chat?.message_id }, { id: s, title: 'Owl notes', message: m2 })

  await w.fixture.deleteChat(s)
  const after = await w.gallery.listedItem(s1.record.id)
  assert.deepEqual({ id: after.chat?.id, title: after.chat?.title }, { id: f2, title: await chatTitle(w, f2) }, 'the more recently updated fork names it')
  const resolved = await w.gallery.resolveChats([s1.record.id])
  assert.equal(resolved.status, 200, `the chat re-resolve answered ${resolved.status}`)
  assert.equal(resolved.body.items[0]?.chat?.id, f2, 'the re-resolve read names the same fork')

  setUpdated(w.daemon, f1, BASE + 3 * MINUTE)
  const later = await w.gallery.listedItem(s1.record.id)
  assert.equal(later.chat?.id, f1, 'the rule follows updated time, not fork order (ich-003)')
})

test("MGGL-C-007.4 after the source chat is deleted, the item's chat points at the more recently updated fork's message that references it", async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-007.4')
  const s = await w.chat('Owl notes')
  w.fixture.question(s, 'draw an owl')
  const s1 = await w.itemInChat(s, smallImage())
  const f1 = await w.fixture.fork(s, s1.message?.message ?? '')
  const f2 = await w.fixture.fork(s, s1.message?.message ?? '')
  setUpdated(w.daemon, f1, BASE + MINUTE)
  setUpdated(w.daemon, f2, BASE + 2 * MINUTE)
  await w.fixture.deleteChat(s)

  const listed = await w.gallery.listedItem(s1.record.id)
  const forkMessages = ((await w.fixture.readChat(f2)).body as { messages: { id: string; role: string }[] }).messages
  const copy = forkMessages.filter((m) => m.role === 'assistant').map((m) => m.id)
  assert.equal(listed.chat?.id, f2)
  assert.ok(listed.chat && copy.includes(listed.chat.message_id), `the chat's message ${listed.chat?.message_id} is F2's copy of m2 (${copy.join(', ')})`)
})

test("MGGL-C-007.1 an item from chat B lists chat B and the message that holds it, so Open in chat opens it there", async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-007.1')
  const b = await w.chat(SEED_TITLES.B)
  for (let n = 0; n < 4; n++) w.fixture.question(b, `question ${n + 1}`)
  const b1 = await w.itemInChat(b, smallImage())
  for (let n = 0; n < 25; n++) w.fixture.question(b, `later ${n + 1}`)

  const listed = await w.gallery.listedItem(b1.record.id)
  assert.deepEqual({ id: listed.chat?.id, message: listed.chat?.message_id, path: listed.chat?.branch_path }, { id: b, message: b1.message?.message, path: [] })
})

test('MGGL-C-007.2 an item made through the API lists no chat, so it offers no Open in chat', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-007.2')
  const p1 = await w.apiItem(smallImage())
  assert.equal((await w.gallery.listedItem(p1.record.id)).chat, null)
})

test('MGGL-C-007.3 an item on a branch not shown lists the branch path whose activation shows its message', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-007.3')
  const a = await w.chat(SEED_TITLES.A)
  w.fixture.question(a, 'draw a fox')
  const first = await w.itemInChat(a, smallImage())
  const firstVersion = first.message?.message ?? ''
  w.daemon.deps.db.deactivateMessage(firstVersion)
  const shownVersion = w.daemon.deps.db.addMessage(a, 'assistant', 'second version', { variantGroup: firstVersion }).id
  const a2 = await w.itemOnMessage({ conversation: a, message: shownVersion }, smallImage(2000))

  const hidden = await w.gallery.listedItem(first.record.id)
  assert.equal(hidden.chat?.message_id, firstVersion)
  assert.ok((hidden.chat?.branch_path ?? []).length > 0, 'a hidden-branch item lists the activations that show it')
  for (const messageId of hidden.chat?.branch_path ?? []) {
    const res = await fetch(`${w.daemon.origin}/api/v1/conversations/${a}/messages/${messageId}/activate`, { method: 'POST' })
    assert.equal(res.status, 200, `activating ${messageId} answered ${res.status}`)
  }
  const shown = w.daemon.deps.db.getMessages(a).map((m) => m.id)
  assert.ok(shown.includes(firstVersion), 'after the branch path the first version is shown')
  assert.deepEqual((await w.gallery.listedItem(a2.record.id)).chat?.branch_path, [shownVersion], 'the other version now needs its own activation')
})

test('MGGL-C-008.1 an item referenced by one chat lists one referencing chat with its title, for the dialog body naming it', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-008.1')
  const b = await w.chat(SEED_TITLES.B)
  const b1 = await w.itemInChat(b, smallImage())
  assert.deepEqual((await w.gallery.listedItem(b1.record.id)).referencing_chats, { count: 1, title: SEED_TITLES.B })
})

test('MGGL-C-008.8 an item shared by its source chat and a fork lists 2 referencing chats, and 3 with a second fork (dc-008)', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-008.8')
  const s = await w.chat('Owl notes')
  w.fixture.question(s, 'draw an owl')
  const s1 = await w.itemInChat(s, smallImage())
  await w.fixture.fork(s, s1.message?.message ?? '')
  assert.equal((await w.gallery.listedItem(s1.record.id)).referencing_chats.count, 2)
  await w.fixture.fork(s, s1.message?.message ?? '')
  assert.equal((await w.gallery.listedItem(s1.record.id)).referencing_chats.count, 3)
})

test('MGGL-C-008.9 an item made through the API lists no referencing chat, for the body without a chat', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-008.9')
  const p1 = await w.apiItem(smallImage())
  assert.equal((await w.gallery.listedItem(p1.record.id)).referencing_chats.count, 0)
})

test('MGGL-W-001.2 the gallery item route answers an item by its ID, a deleted item with the deleted marker, and an unknown ID as not found', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-W-001.2')
  const b = await w.chat(SEED_TITLES.B)
  const kept = await w.itemInChat(b, smallImage())
  const gone = await w.itemInChat(b, smallImage(2000))
  await w.daemon.client.deleteMedia(gone.record.id)

  const read = await w.gallery.item(kept.record.id)
  assert.deepEqual({ status: read.status, id: read.body.id, chat: read.body.chat?.id }, { status: 200, id: kept.record.id, chat: b })
  const deleted = await w.gallery.item(gone.record.id)
  assert.deepEqual({ status: deleted.status, deleted: deleted.body.deleted, reason: deleted.body.reason }, { status: 200, deleted: true, reason: specStrings()['mgen.media.deleted'] })
  const unknown = await w.gallery.item('00000000-0000-4000-8000-000000000000')
  assert.equal(unknown.status, 404, 'an unknown ID is not found, never another item')
})

test('MGGL-C-010.1 a remote credential without media:generate is refused the gallery listing; with it the items are listed (control)', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-010.1')
  const a = await w.chat(SEED_TITLES.A)
  const a1 = await w.itemInChat(a, smallImage())
  const without = IngressCaller.open(w.daemon, ['models:use'])
  t.after(() => without.close())
  const refused = await GalleryClient.ingress(without).listing()
  assertPermissionDenied(refused, 'media:generate', 'the gallery listing without media:generate')
  assert.ok(!JSON.stringify(refused.body).includes(a1.record.id), 'the refusal lists nothing')
  without.close()

  const allowed = IngressCaller.open(w.daemon, ['models:use', 'media:generate'])
  t.after(() => allowed.close())
  const listed = await GalleryClient.ingress(allowed).listing()
  assert.equal(listed.status, 200, `the control credential's listing answered ${listed.status}`)
  assert.deepEqual(listed.body.items.map((item) => item.id), [a1.record.id])
})

test('MGGL-C-006.1 MGGL-C-005.1 a finished job’s item lists first, and the item route carries its mode, prompt, seed, steps, workflow, created time and size', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-006.1')
  const chat = await w.chat(SEED_TITLES.A)
  await w.itemInChat(chat, smallImage(), { createdAt: BASE })
  const anchor = w.fixture.answer(chat)
  const { mediaIds } = await w.fixture.generate(w.events, { mode: 'text_to_image', prompt: 'a viewer fox', seed: 1234, steps: 9, origin: { kind: 'chat', ...anchor } })
  const made = mediaIds[0] ?? ''
  assert.equal((await w.gallery.listedIds())[0], made, 'the new item is first')

  const read = await w.gallery.item(made)
  assert.equal(read.status, 200, `the item route answered ${read.status}`)
  const record = await w.daemon.client.mediaRead(made)
  const resolved = (read.body.resolved ?? {}) as { seed?: number; steps?: number }
  assert.deepEqual(
    { mode: read.body.mode, prompt: read.body.prompt ?? (read.body.resolved as { prompt?: string } | null)?.prompt, seed: resolved.seed, steps: resolved.steps, workflow: read.body.workflow, created_at: read.body.created_at, bytes: read.body.bytes },
    { mode: 'text_to_image', prompt: 'a viewer fox', seed: 1234, steps: 9, workflow: record.body.workflow, created_at: record.body.created_at, bytes: record.body.bytes },
  )
  assert.ok(read.body.workflow?.name && read.body.workflow.version, 'with the workflow name and version')
})
