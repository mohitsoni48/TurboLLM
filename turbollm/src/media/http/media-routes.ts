// The media store routes (MGEN-C-052-058, MGEN-C-108): read, file, list, summary, register and delete, mounted on the
// daemon's API and on the Turbo Link façade with the same handlers. A Turbo Link token reaches only its own items.
import type { Context, Hono } from 'hono'
import type { MediaCredential } from '../domain/access'
import type { MediaModule } from '../media-module'
import { MediaRejectedError } from '../store/media-store'
import type { MediaItem } from '../store/media-repository'
import { deletedView, mediaView } from './media-views'
import { refuse } from './refusal'
import { answerStoredFile } from './stored-file-answer'
import { denied, type MediaMount, notFound } from './route-access'
import { readRegistration } from './registration-body'
import { ForwardRefusal } from '../backend/forwarding/forwarded-media'
import { hostFile, hostRecord, hostSummary } from './host-media'

/** `onDeleted` hears each item a delete actually removed (the gallery's log line, MGGL-C-107). */
export function registerMediaRoutes(app: Hono, media: MediaModule, mount: MediaMount, onDeleted?: (item: MediaItem) => void): void {
  const base = `${mount.prefix}/media`

  app.get(base, (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'media_list')
    if (refusal) return refusal
    const type = c.req.query('type')
    const limit = Number(c.req.query('limit') ?? '') || undefined
    const page = media.store.list({
      type: type === 'image' || type === 'video' ? type : undefined,
      originKind: c.req.query('origin') || undefined,
      chat: c.req.query('chat') || undefined,
      credential: credential.kind === 'link' ? credential.identity : undefined,
      cursor: c.req.query('cursor') || undefined,
      limit,
    })
    return c.json({ items: page.items.map(mediaView), next_cursor: page.nextCursor })
  })

  app.get(`${base}/summary`, async (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'summary')
    if (refusal) return refusal
    return media.forwarding ? hostSummary(c, media.forwarding) : c.json(media.store.summary(credential))
  })

  app.post(base, async (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'media_register')
    if (refusal) return refusal
    return register(c, media, credential, mount)
  })

  app.get(`${base}/:id`, async (c) => {
    const found = visibleItem(c, media, mount.credentialOf(c), 'media_read')
    if (found instanceof Response) return found
    if (!media.store.repo.isLive(found.id)) return c.json(deletedView(found))
    return media.forwarding?.media.isOnHost(found.id) ? hostRecord(c, media.forwarding, found) : c.json(mediaView(found))
  })

  app.get(`${base}/:id/file`, async (c) => {
    const found = visibleItem(c, media, mount.credentialOf(c), 'media_read')
    if (found instanceof Response) return found
    if (media.forwarding?.media.isOnHost(found.id) && media.store.repo.isLive(found.id)) return hostFile(c, media.forwarding, found)
    // One byte range honoured (DLSF-C-108, superseding MSTI-C-004.2): a forwarding device relays a browser's resume or
    // seek through this read.
    return answerStoredFile(c, media.store, found, { ranges: 'single_range', validator: 'media_id' }) ?? notFound(c)
  })

  app.delete(`${base}/:id`, (c) => {
    const found = visibleItem(c, media, mount.credentialOf(c), 'media_delete')
    if (found instanceof Response) return found
    media.store.delete(found.id, 'by_sweep')
    media.forwarding?.media.followDeleted([found])
    const item = media.store.get(found.id) ?? found
    if (found.deletedAt === null && item.deletedAt !== null) onDeleted?.(item)
    return c.json(deletedView(item))
  })
}

/** The item `:id` when the credential may reach it, else the refusal or not found. */
function visibleItem(c: Context, media: MediaModule, credential: MediaCredential, action: string): MediaItem | Response {
  const refusal = denied(c, credential, action)
  if (refusal) return refusal
  const item = media.store.get(c.req.param('id') ?? '')
  if (!item) return notFound(c)
  return denied(c, credential, action, item.credential) ?? item
}

async function register(c: Context, media: MediaModule, credential: MediaCredential, mount: MediaMount): Promise<Response> {
  const forwarding = media.forwarding
  try {
    const outcome = await readRegistration(c.req.raw, (details, file) => {
      if (forwarding) return forwarding.media.register(details, file, credential.identity)
      const origin = mount.originOf(c, details.origin)
      const { prompt, mode, requestKey, createdAt } = details
      return media.store.register({ source: file, origin, credential: credential.identity, prompt, mode, requestKey, createdAt })
    })
    if (!outcome.ok) return refuse(c, 'invalid_input', { fields: outcome.fields })
    return c.json(mediaView(outcome.item), 201)
  } catch (error) {
    if (error instanceof MediaRejectedError && error.reason === 'no_message') return refuse(c, 'invalid_input', { fields: [{ field: 'origin.message', rule: error.message }] })
    if (error instanceof MediaRejectedError) return refuse(c, error.reason === 'too_large' ? 'output_too_large' : 'output_unsupported')
    if (error instanceof ForwardRefusal) return refuse(c, error.category, { machine: error.machine })
    throw error
  }
}
