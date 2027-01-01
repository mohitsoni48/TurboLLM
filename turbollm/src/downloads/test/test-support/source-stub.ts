// Source stub (downloads-safety harness): the origins a model download fetches from
// (`huggingface.co`, `cdn-lfs.dlsf.test`, `raw.dlsf.test`, `other.dlsf.test`, `models.dlsf.test`),
// answered in process as a `DownloadGet`, so no test reaches a real host. Each file can send a
// strong or weak ETag, a Last-Modified or none; ignore `Range`; answer a ranged request 416 with or
// without `bytes */<n>`; switch to another version after a set request; answer a 206 from another
// byte; end its body cleanly after a set byte count with no length; hold its body at set byte offsets
// until the test releases it; or answer a fixed status. Every request is recorded with the headers
// the manager sent and the bytes the stub sent.
import { createHash } from 'node:crypto'
import type { DownloadGet } from '../../http-get'

export interface SourceVersion {
  bytes: Buffer
  /** Sent as `ETag`; `null` sends none. A weak tag is written `W/"…"`. */
  etag: string | null
  lastModified?: string
}

export interface SourceFile extends SourceVersion {
  /** Absolute address, for example `https://raw.dlsf.test/raw.gguf`. */
  url: string
  /** Answer every request with the whole file (200), as a source that ignores `Range`. */
  ignoreRange?: boolean
  /** Answer a ranged request 416; `length` sends `content-range: bytes *\/<length>`. */
  rangedAnswer416?: { length?: number }
  /** Answer a request without a range 416 too. */
  unrangedAnswer416?: boolean
  /** From request number `afterRequests + 1` on, serve this version instead. */
  switchTo?: SourceVersion & { afterRequests: number }
  /** A 206 whose range starts this many bytes before the asked start. */
  partialReplyShift?: number
  /** No `content-length`; the body ends cleanly after this many bytes of the file. */
  cutAfter?: number
  /** No `content-length` header (the body still ends at the file's end unless `cutAfter`). */
  noLength?: boolean
  /** Answer with this status and an empty body. */
  status?: number
  /** Answer the first this-many requests 500, then serve the file. */
  failRequests?: number
  /** Sent as `content-length` instead of the file's length (the body is still the file's bytes). */
  declaredLength?: number
  /** Serve the versions in turn, one per request, as a CDN whose edges disagree. */
  alternate?: SourceVersion[]
  /** Answer a ranged request whose `If-Range` names another ETag with the whole file, as RFC 9110 says. */
  ignoreIfRange?: boolean
  /** Absolute file offsets where the body waits until {@link SourceStub.release} is called. */
  holdAt?: number[]
}

export interface SourceRequest {
  url: string
  origin: string
  path: string
  authorization: string | undefined
  range: string | undefined
  ifRange: string | undefined
  status: number
  bytesSent: number
}

interface Served {
  file: SourceFile
  requests: number
  waiting: Array<() => void>
  released: number
}

const CHUNK_BYTES = 64 * 1024

export class SourceStub {
  readonly requests: SourceRequest[] = []
  private readonly files = new Map<string, Served>()

  /** The `DownloadGet` a manager under test requests through. */
  readonly get: DownloadGet = (url, init) => this.answer(url, init.headers, init.signal)

  serve(file: SourceFile): SourceFile {
    this.files.set(file.url, { file, requests: 0, waiting: [], released: 0 })
    return file
  }

  /** Lets the body of `url` past its next hold offset (or past every one with `all`). */
  release(url: string, all = false): void {
    const served = this.servedOf(url)
    served.released = all ? Number.POSITIVE_INFINITY : served.released + 1
    for (const wake of served.waiting.splice(0)) wake()
  }

  requestsFor(url: string): SourceRequest[] {
    return this.requests.filter((request) => request.url === url)
  }

  private servedOf(url: string): Served {
    const served = this.files.get(url)
    if (!served) throw new Error(`source stub: no file is served at ${url}`)
    return served
  }

  private async answer(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
    if (signal.aborted) throw abortError(signal)
    const served = this.files.get(url)
    const parsed = new URL(url)
    const header = (name: string): string | undefined =>
      Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]
    const request: SourceRequest = {
      url,
      origin: parsed.origin,
      path: parsed.pathname,
      authorization: header('authorization'),
      range: header('range'),
      ifRange: header('if-range'),
      status: 404,
      bytesSent: 0,
    }
    this.requests.push(request)
    if (!served) return new Response(null, { status: 404 })
    served.requests++
    if (Number.isFinite(served.released)) served.released = 0
    const version = currentVersion(served)
    const reply = served.requests <= (served.file.failRequests ?? 0) ? failed(version) : replyFor(served.file, version, request.range, request.ifRange)
    request.status = reply.status
    if (reply.body === null) return new Response(null, { status: reply.status, headers: reply.headers })
    return new Response(this.bodyOf(served, version.bytes, reply.body, request, signal), {
      status: reply.status,
      headers: reply.headers,
    })
  }

  private bodyOf(
    served: Served,
    bytes: Buffer,
    span: { start: number; end: number },
    request: SourceRequest,
    signal: AbortSignal,
  ): ReadableStream<Uint8Array> {
    let offset = span.start
    let holdIndex = 0
    const holds = (served.file.holdAt ?? []).filter((at) => at > span.start).sort((a, b) => a - b)
    return new ReadableStream<Uint8Array>({
      start(controller) {
        signal.addEventListener('abort', () => controller.error(abortError(signal)), { once: true })
      },
      pull: async (controller) => {
        if (offset >= span.end) {
          controller.close()
          return
        }
        while (holds[holdIndex] !== undefined && offset >= holds[holdIndex]) {
          if (served.released <= holdIndex) await new Promise<void>((wake) => served.waiting.push(wake))
          holdIndex++
        }
        if (signal.aborted) return
        const limit = Math.min(span.end, offset + CHUNK_BYTES, holds[holdIndex] ?? Number.POSITIVE_INFINITY)
        const chunk = bytes.subarray(offset, limit)
        offset = limit
        request.bytesSent += chunk.length
        controller.enqueue(new Uint8Array(chunk))
      },
    })
  }
}

interface Reply {
  status: number
  headers: Headers
  body: { start: number; end: number } | null
}

function currentVersion(served: Served): SourceVersion {
  const turns = served.file.alternate
  if (turns && turns.length > 0) return turns[(served.requests - 1) % turns.length]
  const next = served.file.switchTo
  return next && served.requests > next.afterRequests ? next : served.file
}

function headersOf(version: SourceVersion): Headers {
  const headers = new Headers()
  if (version.etag !== null) headers.set('etag', version.etag)
  if (version.lastModified) headers.set('last-modified', version.lastModified)
  return headers
}

function failed(version: SourceVersion): Reply {
  return { status: 500, headers: headersOf(version), body: null }
}

function replyFor(file: SourceFile, version: SourceVersion, range: string | undefined, ifRange: string | undefined): Reply {
  const headers = headersOf(version)
  if (file.status !== undefined) return { status: file.status, headers, body: null }
  const size = version.bytes.length
  const otherVersion = ifRange !== undefined && !file.ignoreIfRange && ifRange !== version.etag && ifRange !== version.lastModified
  const start = range === undefined || file.ignoreRange || otherVersion ? undefined : rangeStart(range)
  if (start === undefined) {
    if (file.unrangedAnswer416) return refusedRange(headers, size)
    return wholeReply(file, headers, size)
  }
  if (file.rangedAnswer416 || start >= size) {
    return refusedRange(headers, file.rangedAnswer416 ? file.rangedAnswer416.length : size)
  }
  const from = Math.max(0, start - (file.partialReplyShift ?? 0))
  headers.set('content-range', `bytes ${from}-${size - 1}/${size}`)
  headers.set('content-length', String(size - from))
  return { status: 206, headers, body: { start: from, end: size } }
}

function wholeReply(file: SourceFile, headers: Headers, size: number): Reply {
  const end = file.cutAfter ?? size
  if (file.cutAfter === undefined && !file.noLength) headers.set('content-length', String(file.declaredLength ?? size))
  return { status: 200, headers, body: { start: 0, end } }
}

function refusedRange(headers: Headers, length: number | undefined): Reply {
  if (length !== undefined) headers.set('content-range', `bytes */${length}`)
  return { status: 416, headers, body: null }
}

function rangeStart(range: string): number | undefined {
  const match = /^bytes=(\d+)-$/.exec(range.trim())
  return match ? Number(match[1]) : undefined
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('This operation was aborted', 'AbortError')
}

/** Deterministic file bytes of `size`, different for each `seed`. */
export function fileBytes(size: number, seed: string): Buffer {
  const out = Buffer.alloc(size)
  let block = createHash('sha256').update(seed).digest()
  for (let offset = 0; offset < size; offset += block.length) {
    block.copy(out, offset)
    block = createHash('sha256').update(block).digest()
  }
  return out
}

export function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}
