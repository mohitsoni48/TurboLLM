// Thumbnails, transfer addresses and the transfer route (plan section 5, MGGL-C-004, MGGL-C-020, MGGL-C-104, SF-4,
// SF-5). The thumbnail and address routes are mounted on the daemon's API and the Turbo Link façade; the transfer route
// `GET /api/v1/media-transfer/:token` needs no credential (lanAuth exempts it): the token is the credential, bound to
// the one that asked. A forwarding device streams from its media host and keeps no copy (MGGL-C-050.6).
import type { Context, Hono } from 'hono'
import { createReadStream } from 'node:fs'
import { Readable as NodeReadable } from 'node:stream'
import type { AddressRequest, TransferAddress } from '../../../contract/media-gallery'
import type { ForwardedMedia, HostRead } from '../../backend/forwarding/forwarded-media'
import { hostUnreachable } from '../../http/host-media'
import { refuse } from '../../http/refusal'
import { denied, type MediaMount, notFound } from '../../http/route-access'
import type { MediaItem } from '../../store/media-repository'
import type { MediaStore } from '../../store/media-store'
import { deletedRefusal } from '../gallery-refusals'
import { downloadName } from '../domain/download-name'
import { utcOffsetMinutes } from '../domain/time-zone'
import type { ThumbnailCache } from '../thumbnails/thumbnail-cache'
import { byteRange } from './byte-range'
import type { TransferTarget, TransferTokens } from './transfer-tokens'

export const TRANSFER_PATH = '/api/v1/media-transfer'

/** A media mount that also names the API key a request presented (a token is bound to it). */
export interface GalleryMount extends MediaMount {
  keyIdOf(c: Context): string | null
}

export interface TransferParts {
  store: MediaStore
  forwarded: ForwardedMedia | null
  thumbnails: ThumbnailCache
  tokens: TransferTokens
  /** Whether a bound key still exists and may still reach `target` (media needs `media:generate`). */
  keyStillValid(keyId: string, target: TransferTarget): boolean
  /** Streams an export a token names (export-routes.ts). */
  serveExport(c: Context, target: Extract<TransferTarget, { kind: 'export' }>): Promise<Response>
}

export function registerMediaTransferRoutes(app: Hono, parts: TransferParts, mounts: readonly GalleryMount[]): void {
  for (const mount of mounts) {
    app.get(`${mount.prefix}/media/:id/thumbnail`, async (c) => {
      const item = visible(c, parts.store, mount, 'media_read')
      if (item instanceof Response) return item
      if (!parts.store.repo.isLive(item.id)) return notFound(c)
      if (parts.forwarded?.isOnHost(item.id)) return hostStream(c, await parts.forwarded.thumbnail(item.id, c.req.raw.signal), 'image/jpeg')
      const cached = await parts.thumbnails.thumbnail(item)
      if (cached.kind !== 'ready') return notFound(c)
      return c.body(NodeReadable.toWeb(createReadStream(cached.path)) as ReadableStream<Uint8Array>, 200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' })
    })

    app.post(`${mount.prefix}/media/:id/address`, async (c) => {
      const item = visible(c, parts.store, mount, 'media_read')
      if (item instanceof Response) return item
      const body = await addressRequest(c)
      if (!body) return refuse(c, 'invalid_input', { fields: [{ field: 'purpose', rule: 'must be download or view' }] })
      if (!parts.store.repo.isLive(item.id)) return deletedRefusal(c)
      const unreachable = await hostOutOfReach(c, parts.forwarded, item.id)
      if (unreachable) return unreachable
      const issued = parts.tokens.issue({ kind: 'media', mediaId: item.id, purpose: body.purpose, tz: body.tz }, mount.keyIdOf(c))
      const answer: TransferAddress = { url: `${TRANSFER_PATH}/${issued.token}`, expires_at: issued.expiresAt }
      return c.json(answer)
    })
  }

  app.get(`${TRANSFER_PATH}/:token`, async (c) => {
    const target = parts.tokens.take(c.req.param('token'), (keyId, target) => parts.keyStillValid(keyId, target))
    if (!target) return c.body(null, 404)
    if (target.kind === 'export') return parts.serveExport(c, target)
    const item = parts.store.get(target.mediaId)
    if (!item || !parts.store.repo.isLive(item.id)) return c.body(null, 404)
    const disposition = target.purpose === 'download' ? `attachment; filename="${fileName(item, target.tz)}"` : 'inline'
    if (parts.forwarded?.isOnHost(item.id)) return hostStream(c, await parts.forwarded.file(item.id, c.req.raw.signal), item.mediaType, { 'content-disposition': disposition, 'content-length': String(item.bytes) })
    return localFile(c, parts.store, item, disposition, target.purpose === 'view')
  })
}

/** The refusal when the item is on the media host and the host cannot serve it now, else null. */
async function hostOutOfReach(c: Context, forwarded: ForwardedMedia | null, mediaId: string): Promise<Response | null> {
  if (!forwarded?.isOnHost(mediaId)) return null
  const reach = await forwarded.reachable(mediaId)
  return reach.kind === 'ok' ? null : hostRefusal(c, reach)
}

/** The item `:id` when the credential may reach it, else the refusal or not found. */
function visible(c: Context, store: MediaStore, mount: MediaMount, action: string): MediaItem | Response {
  const credential = mount.credentialOf(c)
  const refusal = denied(c, credential, action)
  if (refusal) return refusal
  const item = store.get(c.req.param('id') ?? '')
  if (!item) return notFound(c)
  return denied(c, credential, action, item.credential) ?? item
}

async function addressRequest(c: Context): Promise<AddressRequest | null> {
  const body = (await c.req.json().catch(() => null)) as { purpose?: unknown; tz?: unknown } | null
  if (body?.purpose !== 'download' && body?.purpose !== 'view') return null
  return { purpose: body.purpose, tz: typeof body.tz === 'string' && body.tz !== '' ? body.tz : 'UTC' }
}

/** `value:mggl.download.name` in the page's local time at the item's created time (SF-5). */
function fileName(item: MediaItem, tz: string): string {
  return downloadName({
    mode: item.mode,
    created_utc: new Date(item.createdAt).toISOString(),
    utc_offset_minutes: utcOffsetMinutes(tz, item.createdAt),
    media_id: item.id,
    content_type: item.mediaType,
  })
}

/** The answer when the media host cannot serve: out of reach, or refusing this device's token. */
export function hostRefusal(c: Context, read: Exclude<HostRead<unknown>, { kind: 'ok' }>): Response {
  if (read.kind === 'host_unreachable') return hostUnreachable(c, read.machine)
  if (read.kind === 'forward_forbidden') return refuse(c, 'forward_forbidden', { machine: read.machine })
  return notFound(c)
}

function hostStream(c: Context, read: HostRead<ReadableStream<Uint8Array>>, contentType: string, extra: Record<string, string> = {}): Response {
  if (read.kind !== 'ok') return hostRefusal(c, read)
  return c.body(read.value, 200, { 'content-type': contentType, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', ...extra })
}

function localFile(c: Context, store: MediaStore, item: MediaItem, disposition: string, ranged: boolean): Response {
  const range = ranged ? byteRange(c.req.header('range'), item.bytes) : null
  if (range === 'unsatisfiable') return c.body(null, 416, { 'content-range': `bytes */${item.bytes}` })
  const file = store.file(item.id, range ?? undefined)
  if (!file) return c.body(null, 404)
  const headers: Record<string, string> = {
    'content-type': item.mediaType,
    'content-disposition': disposition,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    ...(ranged ? { 'accept-ranges': 'bytes' } : {}),
  }
  const body = NodeReadable.toWeb(file) as ReadableStream<Uint8Array>
  if (!range) return c.body(body, 200, { ...headers, 'content-length': String(item.bytes) })
  return c.body(body, 206, { ...headers, 'content-length': String(range.end - range.start + 1), 'content-range': `bytes ${range.start}-${range.end}/${item.bytes}` })
}
