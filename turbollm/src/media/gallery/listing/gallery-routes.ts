// The gallery's read routes (plan section 5, MGGL-C-101, MGGL-C-010): the listing, newest first with the type and
// chat filters and pages of `value:mggl.page_size`; one item (a deleted one as the deleted view, as Media read does);
// the item chats read again; and the chat filter's options. On the daemon's API only, behind `media:generate`. A
// forwarding device answers from its own records, never asking its media host.
import type { Context, Hono } from 'hono'
import type { ChatOptionsAnswer, GalleryPage, ItemChatsAnswer } from '../../../contract/media-gallery'
import { itemView } from '../../domain/access'
import { deletedView } from '../../http/media-views'
import type { MediaItem } from '../../store/media-repository'
import { denied, type MediaMount, notFound } from '../../http/route-access'
import type { MediaStore } from '../../store/media-store'
import { GALLERY_VALUES } from '../domain/gallery-values'
import type { GalleryListing } from './gallery-listing'
import type { GalleryQueries } from './gallery-queries'

const GALLERY = '/media-generation/gallery'
const MAX_RESOLVE_IDS = 200

export interface GalleryReads {
  store: MediaStore
  listing: GalleryListing
  queries: GalleryQueries
}

export function registerGalleryRoutes(app: Hono, reads: GalleryReads, mount: MediaMount): void {
  const base = `${mount.prefix}${GALLERY}`

  app.get(`${base}/items`, (c) => {
    const refusal = denied(c, mount.credentialOf(c), 'media_list')
    if (refusal) return refusal
    const type = c.req.query('type')
    const page = reads.store.list({
      type: type === 'image' || type === 'video' ? type : undefined,
      chat: c.req.query('chat') || undefined,
      view: itemView(mount.credentialOf(c)),
      cursor: c.req.query('cursor') || undefined,
      limit: Number(c.req.query('limit') ?? '') || GALLERY_VALUES.pageSize,
    })
    const answer: GalleryPage = { items: reads.listing.view(page.items), next_cursor: page.nextCursor }
    return c.json(answer)
  })

  app.get(`${base}/items/:id`, (c) => {
    const refusal = denied(c, mount.credentialOf(c), 'media_read')
    if (refusal) return refusal
    const item = reads.store.get(c.req.param('id'))
    if (!item || !reads.store.reaches(mount.credentialOf(c), item)) return notFound(c)
    if (!reads.store.repo.isLive(item.id)) return c.json(deletedView(item))
    return c.json(reads.listing.view([item])[0])
  })

  app.post(`${base}/chats`, async (c) => {
    const refusal = denied(c, mount.credentialOf(c), 'media_list')
    if (refusal) return refusal
    const items = (await requestedIds(c)).map((id) => reads.store.get(id)).filter((item) => item !== null && reads.store.reaches(mount.credentialOf(c), item)) as MediaItem[]
    const chats = reads.listing.chatsOf(items)
    const answer: ItemChatsAnswer = { items: items.map((item) => ({ id: item.id, ...(chats.get(item.id) ?? { chat: null, referencing_chats: { count: 0 } }) })) }
    return c.json(answer)
  })

  app.get(`${base}/chat-options`, (c) => {
    const refusal = denied(c, mount.credentialOf(c), 'media_list')
    if (refusal) return refusal
    // Chat titles are chat content: a credential narrowed to its own items gets none.
    const narrowed = itemView(mount.credentialOf(c))?.orChatItems === false
    const answer: ChatOptionsAnswer = { chats: narrowed ? [] : reads.queries.chatsWithItems() }
    return c.json(answer)
  })
}

/** The item IDs of a re-resolve body; at most MAX_RESOLVE_IDS, strings only. */
async function requestedIds(c: Context): Promise<string[]> {
  const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null
  const ids = Array.isArray(body?.ids) ? body.ids : []
  return ids.filter((id): id is string => typeof id === 'string').slice(0, MAX_RESOLVE_IDS)
}
