// The media store routes (MGEN-C-052-058, MGEN-C-108): read, file, list, summary, register and delete, mounted on the
// daemon's API and on the Turbo Link façade with the same handlers. A Turbo Link token reaches only its own items.
import type { Context, Hono } from 'hono'
import { Readable } from 'node:stream'
import type { MediaCredential } from '../domain/access'
import type { MediaModule } from '../media-module'
import { MediaRejectedError } from '../store/media-store'
import type { MediaItem } from '../store/media-repository'
import { deletedView, mediaView } from './media-views'
import { refuse } from './refusal'
import { denied, type MediaMount, notFound } from './route-access'
import { readRegistration } from './registration-body'

export function registerMediaRoutes(app: Hono, media: MediaModule, mount: MediaMount): void {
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

  app.get(`${base}/summary`, (c) => {
    const credential = mount.credentialOf(c)
    return denied(c, credential, 'summary') ?? c.json(media.store.summary(credential))
  })

  app.post(base, async (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'media_register')
    if (refusal) return refusal
    return register(c, media, credential)
  })

  app.get(`${base}/:id`, (c) => {
    const found = visibleItem(c, media, mount.credentialOf(c), 'media_read')
    if (found instanceof Response) return found
    return c.json(media.store.repo.isLive(found.id) ? mediaView(found) : deletedView(found))
  })

  app.get(`${base}/:id/file`, (c) => {
    const found = visibleItem(c, media, mount.credentialOf(c), 'media_read')
    if (found instanceof Response) return found
    const file = media.store.file(found.id)
    if (!file) return notFound(c)
    const headers = { 'content-type': found.mediaType, 'content-length': String(found.bytes), 'x-content-type-options': 'nosniff' }
    return c.body(Readable.toWeb(file) as ReadableStream<Uint8Array>, 200, headers)
  })

  app.delete(`${base}/:id`, (c) => {
    const found = visibleItem(c, media, mount.credentialOf(c), 'media_delete')
    if (found instanceof Response) return found
    media.store.delete(found.id)
    const item = media.store.get(found.id) ?? found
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

async function register(c: Context, media: MediaModule, credential: MediaCredential): Promise<Response> {
  try {
    const outcome = await readRegistration(c.req.raw, (details, file) =>
      media.store.register({ source: file, origin: details.origin, credential: credential.identity, prompt: details.prompt, mode: details.mode }),
    )
    if (!outcome.ok) return refuse(c, 'invalid_input', { fields: outcome.fields })
    return c.json(mediaView(outcome.item), 201)
  } catch (error) {
    if (error instanceof MediaRejectedError) return refuse(c, error.reason === 'too_large' ? 'output_too_large' : 'output_unsupported')
    throw error
  }
}
