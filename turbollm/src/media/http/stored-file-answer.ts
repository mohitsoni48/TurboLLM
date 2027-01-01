// The one serve step for a stored local file (MSTI-C-104): the parent's media file read, the gallery's transfer
// address and the API's video content each answer through it with their own rules. Every answer that carries bytes
// has the stored content type, `x-content-type-options: nosniff` and the length of the body sent, and streams the file
// from media storage. With single ranges, one `Range: bytes=` span is honoured (206 with a content range) through the
// one byte-range parser, an `If-Range` other than the validator asks for the whole file, and an unsatisfiable range
// answers 416 with only `content-range: bytes */<size>` and an empty body (MSTI-SF-8). A forwarded item's host stream
// is not served here, but its relay (downloads-safety DLSF-C-108) builds its headers with the same pieces, so a local
// and a forwarded answer of the same item cannot drift apart.
//
// The interface a route uses: `answerStoredFile(c, store, item, rules)` answers the Response (status, headers, range
// handling, streamed body), or null when the item's file is not in place, which each route answers as its own not found.
import type { Context } from 'hono'
import { Readable } from 'node:stream'
import { byteRange } from '../gallery/transfer/byte-range'
import type { MediaItem } from '../store/media-repository'
import type { MediaStore } from '../store/media-store'

export interface ServeRules {
  /** `single_range`: one asked byte range is served with 206; `whole_file`: the whole file with 200 whatever is asked. */
  ranges: 'single_range' | 'whole_file'
  /** `media_id`: the strong validator `"<media ID>"` is sent and `If-Range` is checked against it. */
  validator: 'media_id' | 'none'
  /** The `content-disposition` to send, when the route has one. */
  disposition?: string
  /** The `cache-control` to send, when the route has one. */
  cache?: 'no-store'
  /** Called once a body has handed on the file's last byte (a download address is spent then, MGGL-C-104). */
  onLastByte?: () => void
}

/** The inclusive bytes of the file an answer carries. */
export interface Span {
  start: number
  end: number
}

type Described = Pick<MediaItem, 'id' | 'mediaType' | 'bytes'>

export function answerStoredFile(c: Context, store: MediaStore, item: MediaItem, rules: ServeRules): Response | null {
  const range = rules.ranges === 'single_range' ? spanAsked(c, item, rules) : null
  if (range === 'unsatisfiable') return unsatisfiable(c, item)
  const file = store.file(item.id, range ?? undefined)
  if (!file) return null
  const web = Readable.toWeb(file) as ReadableStream<Uint8Array>
  const reachesEnd = !range || range.end === item.bytes - 1
  const body = reachesEnd && rules.onLastByte ? onLastByte(web, range ? range.end - range.start + 1 : item.bytes, rules.onLastByte) : web
  return c.body(body, range ? 206 : 200, storedFileHeaders(item, rules, range))
}

/** A 416 answer: the span asked for starts at or past the end of the file. An empty body and only its content range
 *  (MSTI-SF-8). */
export function unsatisfiable(c: Context, item: Described): Response {
  return c.body(null, 416, { 'content-range': `bytes */${item.bytes}` })
}

/** A forwarding device's 416 relayed from the media host: the content range with this file's `accept-ranges` and
 *  validator, as vector `dlsf_forwarded_range` fr-004 and fr-005 ask (DLSF-C-050.4). */
export function relayedUnsatisfiable(c: Context, item: Described): Response {
  return c.body(null, 416, { 'content-range': `bytes */${item.bytes}`, 'accept-ranges': 'bytes', etag: validatorOf(item) })
}

/** The span `Range` asks for, or null for the whole file: also when `If-Range` names anything but this file's strong
 *  validator (RFC 9110 section 13.1.5). */
function spanAsked(c: Context, item: Described, rules: ServeRules): Span | null | 'unsatisfiable' {
  const ifRange = c.req.header('if-range')
  if (rules.validator === 'media_id' && ifRange !== undefined && ifRange.trim() !== validatorOf(item)) return null
  return byteRange(c.req.header('range'), item.bytes)
}

/** The span a 206's `content-range` names, when it is a span of a file of `size` bytes. */
export function spanOfContentRange(header: string | null, size: number): Span | null {
  const match = header ? /^bytes (\d+)-(\d+)\/(\d+)$/.exec(header.trim()) : null
  if (!match || Number(match[3]) !== size) return null
  const span = { start: Number(match[1]), end: Number(match[2]) }
  return span.start <= span.end && span.end < size ? span : null
}

/** The headers of a 200 (no range) or 206 answer of the stored file under a route's rules. */
export function storedFileHeaders(item: Described, rules: ServeRules, range: Span | null): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': item.mediaType,
    'x-content-type-options': 'nosniff',
    'content-length': String(range ? range.end - range.start + 1 : item.bytes),
  }
  if (rules.ranges === 'single_range') headers['accept-ranges'] = 'bytes'
  if (range) headers['content-range'] = `bytes ${range.start}-${range.end}/${item.bytes}`
  if (rules.validator === 'media_id') headers.etag = validatorOf(item)
  if (rules.disposition) headers['content-disposition'] = rules.disposition
  if (rules.cache) headers['cache-control'] = rules.cache
  return headers
}

function validatorOf(item: Pick<MediaItem, 'id'>): string {
  return `"${item.id}"`
}

/** `body` passed through unchanged, calling `delivered` just before the chunk that completes its `length` bytes is
 *  handed on; a reader that cancels earlier (a dropped connection) never calls it. Noted any later, a client that
 *  already had every byte could use a single-use address again. Nothing is read before it is asked for, so a HEAD
 *  request spends nothing. */
export function onLastByte(body: ReadableStream<Uint8Array>, length: number, delivered: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let left = length
  let isNoted = false
  const note = () => {
    if (isNoted) return
    isNoted = true
    delivered()
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await reader.read()
      if (next.done) {
        // A cancel also ends a read in flight as done: only a body that gave every byte counts as delivered.
        if (left <= 0) note()
        controller.close()
        return
      }
      left -= next.value.byteLength
      if (left <= 0) note()
      controller.enqueue(next.value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  }, { highWaterMark: 0 })
}
