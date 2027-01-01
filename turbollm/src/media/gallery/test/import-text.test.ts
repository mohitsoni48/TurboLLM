// Importing a text-only export (contract:mggl-import-text-only; MGGL-C-041, MGGL-C-106) and the import route's two
// suspected bugs the owner decided to fix: SB-13 (the JSON body is read whole, unbounded) and SB-14 (a message entry
// that is not an object fails the import with 500 after the chat was created).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { storedFiles } from '../../test/test-support/store-fixture'
import { galleryFixture } from './test-support/gallery-fixtures'
import { GALLERY_VALUES } from './test-support/gallery-vectors'
import { bootGalleryWorld } from './test-support/gallery-world'
import { conversationIds, importedChatId, notIncludedParts, postDeclaredSize } from './test-support/import-harness'

test('MGGL-C-041.1 a text-only export with two media descriptions imports with two not-included placeholders carrying type and prompt, and no media item', async (t) => {
  const w = await bootGalleryWorld(t, 'MGGL-C-041.1')
  const body = JSON.parse(galleryFixture('text-two-descriptions.turbollm-chat.json').toString('utf8'))
  const chat = importedChatId(await w.gallery.importJson(body), 'the import')
  assert.deepEqual(
    notIncludedParts(w.daemon, chat).map((p) => ({ type: p.type, prompt: p.prompt, mode: p.mode })),
    [
      { type: 'image', prompt: 'fixture prompt 1', mode: 'text_to_image' },
      { type: 'image', prompt: 'fixture prompt 2', mode: 'text_to_image' },
    ],
  )
  assert.deepEqual(storedFiles(w.daemon), [], 'no media item is created')
})

test('SB-13 a JSON import declaring more than value:mggl.import.max_bytes is refused too_large before it is buffered, and no chat is created', async (t) => {
  const w = await bootGalleryWorld(t, 'SB-13')
  const before = conversationIds(w.daemon)
  const answer = await postDeclaredSize(w.daemon, '/api/v1/conversations/import', GALLERY_VALUES.importMaxBytes + 1, Buffer.from('{"format":"export","messages":['), 'application/json')
  const error = answer.body.error as { category?: string } | undefined
  assert.deepEqual({ status: answer.status, category: error?.category }, { status: 413, category: 'too_large' })
  assert.deepEqual(conversationIds(w.daemon), before)
})

test('SB-14 a message entry that is not an object is skipped: the import answers 201 with one chat holding the other message', async (t) => {
  const w = await bootGalleryWorld(t, 'SB-14')
  const before = conversationIds(w.daemon)
  const answer = await w.gallery.importJson({ format: 'export', chat_id: 'x', title: 'T', messages: [{ role: 'user', content: 'hi' }, null, 'text', 7] })
  assert.equal(answer.status, 201, `the import answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`)
  const created = conversationIds(w.daemon).filter((id) => !before.includes(id))
  assert.equal(created.length, 1, `exactly one new chat, found ${created.length}`)
  assert.deepEqual(w.daemon.deps.db.getMessages(created[0] ?? '').map((m) => [m.role, m.content]), [['user', 'hi']])
})
