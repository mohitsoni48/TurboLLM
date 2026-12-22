// What the gallery lists after a chat or one message is deleted, case by case from mggl_reference_delete on a real
// daemon: only items no remaining message references leave the gallery listing, and the storage summary the figure
// reads drops by exactly their size (MGGL-C-005.2, .3, .8, MGGL-C-040.4, MGGL-C-052.5 as the media host sees them).
// Each item is registered under a message of its first referencing chat; every further reference is a message of
// its own chat that references the item (a fork's copy), written by the parent's test reference hook.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessageRef } from '../../test/test-support/store-fixture'
import { paddedPng } from '../../test/test-support/store-fixture'
import { galleryCaseCriteria, galleryVectorTestName, loadGalleryVectors } from './test-support/gallery-vectors'
import { bootGalleryWorld } from './test-support/gallery-world'

interface ReferenceDeleteInput {
  items: { id: string; bytes: number; references: { chat: string; message: string }[] }[]
  delete: { chat: string; message?: string }
}

interface ReferenceDeleteExpect {
  listed: string[]
  removed: string[]
  storage_drop: number
}

const vectors = loadGalleryVectors<ReferenceDeleteInput, ReferenceDeleteExpect>('mggl_reference_delete')

for (const entry of vectors.cases) {
  test(galleryVectorTestName(vectors, entry), async (t) => {
    const w = await bootGalleryWorld(t, galleryCaseCriteria(vectors, entry))
    const chats = new Map<string, string>()
    const messages = new Map<string, ChatMessageRef>()
    const ids = new Map<string, string>()
    const chatId = async (name: string): Promise<string> => {
      const known = chats.get(name) ?? (await w.chat(`chat ${name}`))
      chats.set(name, known)
      return known
    }
    for (const item of entry.input.items) {
      const [origin, ...others] = item.references
      const conversation = await chatId(origin.chat)
      const seeded = await w.itemInChat(conversation, paddedPng(item.bytes, `${item.id}.png`))
      messages.set(origin.message, seeded.message as ChatMessageRef)
      ids.set(item.id, seeded.record.id)
      for (const other of others) {
        assert.ok(!messages.has(other.message), `vector message ${other.message} references more than one item`)
        messages.set(other.message, await w.fixture.reply(await chatId(other.chat), { mediaIds: [seeded.record.id] }))
      }
    }
    const deletedChat = await chatId(entry.input.delete.chat)
    const before = await w.daemon.client.summary()

    if (entry.input.delete.message) await w.fixture.deleteMessage(messages.get(entry.input.delete.message) as ChatMessageRef)
    else await w.fixture.deleteChat(deletedChat)
    for (const name of entry.expect.removed) {
      await w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === ids.get(name), `media.deleted for ${name}`)
    }

    const listedIds = await w.gallery.listedIds()
    assert.equal(new Set(listedIds).size, listedIds.length, 'no item is listed twice')
    const listed = new Set(listedIds)
    const named = (names: string[]) => names.map((name) => ids.get(name) ?? name)
    assert.deepEqual(named(entry.input.items.map((i) => i.id)).filter((id) => listed.has(id)), named(entry.expect.listed), 'still listed, each once')
    const after = await w.daemon.client.summary()
    assert.equal(before.body.total.bytes - after.body.total.bytes, entry.expect.storage_drop, 'the storage figure drops by the removed items’ size')
  })
}
