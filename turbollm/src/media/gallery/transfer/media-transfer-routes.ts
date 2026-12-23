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
  /** The run log read's own answer (api/run-log-answer.ts, downloads-safety DLSF-C-106). */
  serveRunLog(c: Context): Response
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

  app.get(`${TRANSFER_PATH}/:token`, (c) => serveTransfer(c, parts))
}

/** What a transfer token names: an export or a run log (spent when its request starts) or a media file. */
function serveTransfer(c: Context, parts: TransferParts): Promise<Response> | Response {
  const token = c.req.param('token') ?? ''
  const target = parts.tokens.find(token, (keyId, target) => parts.keyStillValid(keyId, target))
  if (!target) return c.body(null, 404)
  if (target.kind === 'media') return serveMedia(c, parts, token, target)
  parts.tokens.spend(token)
  return target.kind === 'export' ? parts.serveExport(c, target) : parts.serveRunLog(c)
}

async function serveMedia(c: Context, parts: TransferParts, token: string, target: Extract<TransferTarget, { kind: 'media' }>): Promise<Response> {
  const item = parts.store.get(target.mediaId)
  if (!item || !parts.store.repo.isLive(item.id)) return c.body(null, 404)
  const disposition = target.purpose === 'download' ? `attachment; filename="${fileName(item, target.tz)}"` : 'inline'
  const spend = () => parts.tokens.spend(token)
  if (parts.forwarded?.isOnHost(item.id)) {
    const read = await parts.forwarded.file(item.id, c.req.raw.signal)
    return hostStream(c, read.kind === 'ok' ? { ...read, value: onLastByte(read.value, spend) } : read, item.mediaType, { 'content-disposition': disposition, 'content-length': String(item.bytes) })
  }
  return localFile(c, parts.store, item, disposition, spend)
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

/** The stored file, or the one span a `Range` asks for (SF-61); `spend` runs once a response delivers the last byte. */
function localFile(c: Context, store: MediaStore, item: MediaItem, disposition: string, spend: () => void): Response {
  const etag = `"${item.id}"`
  const range = rangeAsked(c, etag, item.bytes)
  if (range === 'unsatisfiable') return c.body(null, 416, { 'content-range': `bytes */${item.bytes}` })
  const file = store.file(item.id, range ?? undefined)
  if (!file) return c.body(null, 404)
  const headers: Record<string, string> = {
    'content-type': item.mediaType,
    'content-disposition': disposition,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'accept-ranges': 'bytes',
    etag,
  }
  const reachesEnd = !range || range.end === item.bytes - 1
  const web = NodeReadable.toWeb(file) as ReadableStream<Uint8Array>
  const body = reachesEnd ? onLastByte(web, spend) : web
  if (!range) return c.body(body, 200, { ...headers, 'content-length': String(item.bytes) })
  return c.body(body, 206, { ...headers, 'content-length': String(range.end - range.start + 1), 'content-range': `bytes ${range.start}-${range.end}/${item.bytes}` })
}

/** The span `Range` asks for, or null for the whole file: also when `If-Range` names anything but this file's
 *  strong ETag (RFC 9110 section 13.1.5). */
function rangeAsked(c: Context, etag: string, size: number): ReturnType<typeof byteRange> {
  const ifRange = c.req.header('if-range')
  if (ifRange !== undefined && ifRange.trim() !== etag) return null
  return byteRange(c.req.header('range'), size)
}

/** `body` passed through unchanged, calling `delivered` once its last chunk has been handed on; a reader that
 *  cancels first (a dropped connection) never calls it. */
function onLastByte(body: ReadableStream<Uint8Array>, delivered: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await reader.read()
      if (!next.done) {
        controller.enqueue(next.value)
        return
      }
      controller.close()
      delivered()
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}
