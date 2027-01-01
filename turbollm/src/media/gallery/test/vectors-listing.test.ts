// The gallery listing's order, filters and paging on a real daemon, case by case from the vectors (mggl_filter,
// mggl_paging; MGGL-C-101): each case is seeded through Media register with the vector's created times (SF-3) under
// messages of its chats, then read through `GET /api/v1/media-generation/gallery/items` as the grid reads it. Vector
// item IDs map to the media IDs the daemon gives; two items with the same created time order by media ID, descending.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { VectorCase } from '../../test/test-support/vectors'
import { galleryCaseCriteria, galleryVectorTestName, GALLERY_VALUES, loadGalleryVectors } from './test-support/gallery-vectors'
import { at, bootGalleryWorld, type GalleryWorld, smallImage, smallVideo } from './test-support/gallery-world'

interface FilterInput {
  items: { id: string; type: 'image' | 'video'; created: string; chats: string[] }[]
  filter: { type: 'all' | 'image' | 'video'; chat: string | null }
}

interface FilterExpect {
  ids: string[]
  count: number
  state: 'listed' | 'empty' | 'no_match'
}

const filters = loadGalleryVectors<FilterInput, FilterExpect>('mggl_filter')

for (const entry of filters.cases) {
  test(galleryVectorTestName(filters, entry), async (t) => {
    const w = await bootGalleryWorld(t, galleryCaseCriteria(filters, entry))
    const { ids, chats } = await seedFilterCase(w, entry)
    const query: Record<string, string> = {}
    if (entry.input.filter.type !== 'all') query.type = entry.input.filter.type
    if (entry.input.filter.chat) query.chat = chats.get(entry.input.filter.chat) ?? ''

    const listed = await w.gallery.listedIds(query)
    const expected = entry.expect.ids.map((id) => ids.get(id) ?? id)
    assert.deepEqual(listed, inListingOrder(expected, entry, ids), 'the listing holds the matching items, newest first, each once')
    assert.equal(listed.length, entry.expect.count, 'the count shown equals the items listed')
  })
}

/** Seeds every item under a new assistant message of its first chat; each further chat references it through a
 *  message of its own (as a fork's copy does). API items (no chats) come from the API. */
async function seedFilterCase(w: GalleryWorld, entry: VectorCase<FilterInput, FilterExpect>): Promise<{ ids: Map<string, string>; chats: Map<string, string> }> {
  const chats = new Map<string, string>()
  const chatId = async (name: string): Promise<string> => {
    const known = chats.get(name)
    if (known) return known
    const created = await w.chat(`chat ${name}`)
    chats.set(name, created)
    return created
  }
  if (entry.input.filter.chat) await chatId(entry.input.filter.chat)
  const ids = new Map<string, string>()
  for (const item of entry.input.items) {
    const file = item.type === 'video' ? smallVideo(4096 + ids.size) : smallImage(200 + ids.size)
    const details = { createdAt: at(item.created) }
    const [first, ...others] = item.chats
    const seeded = first ? await w.itemInChat(await chatId(first), file, details) : await w.apiItem(file, details)
    for (const other of others) await w.fixture.reply(await chatId(other), { mediaIds: [seeded.record.id] })
    ids.set(item.id, seeded.record.id)
  }
  return { ids, chats }
}

/** The expected IDs in listing order: created time descending, then media ID descending (fl-008's tie rule). */
function inListingOrder(expected: string[], entry: VectorCase<FilterInput, FilterExpect>, ids: Map<string, string>): string[] {
  const created = new Map(entry.input.items.map((item) => [ids.get(item.id) ?? item.id, at(item.created)]))
  return [...expected].sort((a, b) => (created.get(b) ?? 0) - (created.get(a) ?? 0) || (a < b ? 1 : a > b ? -1 : 0))
}

interface PagingInput {
  count: number
  page_size?: number
  changes?: { after_page: number; add?: number; delete?: string[] }[]
}

interface PagingExpect {
  pages: number
  first_page: number
  repeated: string[]
  skipped: string[]
  fetched_after_delete: string[]
}

const paging = loadGalleryVectors<PagingInput, PagingExpect>('mggl_paging')
const SECOND = 1000

for (const entry of paging.cases) {
  test(galleryVectorTestName(paging, entry), async (t) => {
    const w = await bootGalleryWorld(t, galleryCaseCriteria(paging, entry))
    const chat = await w.chat('paged chat')
    const start = Date.UTC(2026, 10, 1)
    const ids = new Map<string, string>()
    for (let n = 1; n <= entry.input.count; n++) {
      const seeded = await w.itemInChat(chat, smallImage(), { createdAt: start + n * SECOND })
      ids.set(`m${String(n).padStart(4, '0')}`, seeded.record.id)
    }
    const changes = new Map((entry.input.changes ?? []).map((change) => [change.after_page, change]))
    const query: Record<string, string> = entry.input.page_size ? { limit: String(entry.input.page_size) } : {}
    const fetched: string[] = []
    const deleted = new Set<string>()
    const fetchedAfterDelete = new Set<string>()
    let cursor: string | null = null
    let pages = 0
    let firstPage = 0
    do {
      const page = await w.gallery.listing(cursor ? { ...query, cursor } : query)
      assert.equal(page.status, 200, `page ${pages + 1} answered ${page.status} ${JSON.stringify(page.body).slice(0, 200)}`)
      const pageIds = page.body.items.map((item) => item.id)
      pages++
      firstPage ||= pageIds.length
      for (const id of pageIds) if (deleted.has(id)) fetchedAfterDelete.add(id)
      fetched.push(...pageIds)
      cursor = page.body.next_cursor
      const change = changes.get(pages)
      for (let n = 0; n < (change?.add ?? 0); n++) await w.itemInChat(chat, smallImage(300 + n), { createdAt: start + (entry.input.count + 10 + n) * SECOND })
      for (const name of change?.delete ?? []) {
        const id = ids.get(name) ?? ''
        await w.daemon.client.deleteMedia(id)
        deleted.add(id)
      }
    } while (cursor)

    const survivors = [...ids.values()].filter((id) => !deleted.has(id))
    const answer: PagingExpect = {
      pages,
      first_page: firstPage,
      repeated: [...new Set(fetched.filter((id, index) => fetched.indexOf(id) !== index))],
      skipped: survivors.filter((id) => !fetched.includes(id)),
      fetched_after_delete: [...fetchedAfterDelete],
    }
    assert.deepEqual(answer, entry.expect)
    if (!entry.input.page_size) assert.equal(firstPage, Math.min(entry.input.count, GALLERY_VALUES.pageSize), 'the default page is value:mggl.page_size')
  })
}
