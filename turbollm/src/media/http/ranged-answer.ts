// A stored media file's answer with byte ranges (downloads-safety DLSF-C-050, DLSF-C-108): one `bytes=` span and
// `If-Range` honoured (several spans or another unit serve the whole file), the ETag `"<media id>"`, and one header
// builder for every answer of a stored file, whether this device serves it (the media file read, a transfer address)
// or relays it from the media host (a forwarded transfer address), so the two cannot drift apart.
import type { Context } from 'hono'
import { Readable } from 'node:stream'
import { byteRange } from '../gallery/transfer/byte-range'
import type { MediaItem } from '../store/media-repository'
import type { MediaStore } from '../store/media-store'

/** The inclusive bytes of the file an answer carries. */
export interface Span {
  start: number
  end: number
}

type Described = Pick<MediaItem, 'id' | 'mediaType' | 'bytes'>

export function etagOf(item: Pick<MediaItem, 'id'>): string {
  return `"${item.id}"`
}

/** The headers of a 200 (no span) or 206 answer of the stored file; `disposition` only for a transfer address. */
export function storedFileHeaders(item: Described, opts: { disposition?: string; span?: Span | null } = {}): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': item.mediaType,
    ...(opts.disposition ? { 'content-disposition': opts.disposition } : {}),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'accept-ranges': 'bytes',
    etag: etagOf(item),
  }
  const span = opts.span
  if (!span) return { ...headers, 'content-length': String(item.bytes) }
  return { ...headers, 'content-length': String(span.end - span.start + 1), 'content-range': `bytes ${span.start}-${span.end}/${item.bytes}` }
}

/** A 416 answer: the span asked for starts at or past the end of the file. */
export function unsatisfiable(c: Context, item: Described): Response {
  return c.body(null, 416, { 'content-range': `bytes */${item.bytes}`, 'accept-ranges': 'bytes', etag: etagOf(item) })
}

/** The span `Range` asks for, or null for the whole file: also when `If-Range` names anything but this file's strong
 *  ETag (RFC 9110 section 13.1.5). */
export function spanAsked(c: Context, item: Described): Span | null | 'unsatisfiable' {
  const ifRange = c.req.header('if-range')
  if (ifRange !== undefined && ifRange.trim() !== etagOf(item)) return null
  return byteRange(c.req.header('range'), item.bytes)
}

/** The span a 206's `content-range` names, when it is a span of a file of `size` bytes. */
export function spanOfContentRange(header: string | null, size: number): Span | null {
  const match = header ? /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header.trim()) : null
  if (!match || Number(match[3]) !== size) return null
  const span = { start: Number(match[1]), end: Number(match[2]) }
  return span.start <= span.end && span.end < size ? span : null
}

/** The stored file, or the one span asked for. `delivered` runs once an answer has handed on the file's last byte. */
export function answerStoredFile(c: Context, store: MediaStore, item: MediaItem, opts: { disposition?: string; delivered?: () => void } = {}): Response {
  const span = spanAsked(c, item)
  if (span === 'unsatisfiable') return unsatisfiable(c, item)
  const file = store.file(item.id, span ?? undefined)
  if (!file) return c.body(null, 404)
  const web = Readable.toWeb(file) as ReadableStream<Uint8Array>
  const reachesEnd = !span || span.end === item.bytes - 1
  const body = reachesEnd && opts.delivered ? onLastByte(web, opts.delivered) : web
  return c.body(body, span ? 206 : 200, storedFileHeaders(item, { disposition: opts.disposition, span }))
}

/** `body` passed through unchanged, calling `delivered` once its last chunk has been handed on; a reader that cancels
 *  first (a dropped connection) never calls it. */
export function onLastByte(body: ReadableStream<Uint8Array>, delivered: () => void): ReadableStream<Uint8Array> {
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
