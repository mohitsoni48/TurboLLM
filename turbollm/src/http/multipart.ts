// A streaming multipart/form-data reader for the media routes and the engine zip upload: a registered file or an engine
// zip can be 2 GiB (MGEN-C-055.3, downloads-safety DLSF-C-042), so a part's body is handed on as a stream while the
// request is still arriving, never gathered in memory. A handler that fails (a file past its cap) ends the read at
// once, so the refusal is answered before the upload ends.
import { once } from 'node:events'
import { PassThrough, Readable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'

export interface PartHead {
  name: string
  filename: string | null
  contentType: string | null
}

/** Consumes one part's body (to its end, or by destroying it). */
export type PartHandler = (head: PartHead, body: Readable) => Promise<void>

export class MultipartError extends Error {}

const MAX_HEADER_BYTES = 16 * 1024
const CRLF = Buffer.from('\r\n')
const HEADER_END = Buffer.from('\r\n\r\n')

/** The boundary of a multipart/form-data content type, or null for any other type. */
export function multipartBoundary(contentType: string | undefined): string | null {
  if (!contentType || !/^multipart\/form-data\b/i.test(contentType)) return null
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
  return match ? (match[1] ?? match[2]) : null
}

/** Reads every part of `body`, handing each to `handle` in order; rejects with the first handler failure. */
export async function readMultipart(body: ReadableStream<Uint8Array>, boundary: string, handle: PartHandler): Promise<void> {
  const parser = new MultipartParser(Buffer.from(`\r\n--${boundary}`), handle)
  for await (const chunk of Readable.fromWeb(body as WebReadableStream<Uint8Array>)) {
    await parser.push(chunk as Buffer)
    parser.throwIfFailed()
  }
  await parser.finish()
}

type ParserState = 'preamble' | 'after_delimiter' | 'headers' | 'body' | 'done'

class MultipartParser {
  // A leading CRLF lets the first boundary, which has none before it, match the delimiter.
  private buffer: Buffer = Buffer.from(CRLF)
  private state: ParserState = 'preamble'
  private current: PassThrough | null = null
  private readonly handlers: Promise<void>[] = []
  private failure: unknown = null

  constructor(
    private readonly delimiter: Buffer,
    private readonly handle: PartHandler,
  ) {}

  async push(chunk: Buffer): Promise<void> {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    while (await this.step()) {
      if (this.failure !== null) return
    }
  }

  throwIfFailed(): void {
    if (this.failure !== null) throw this.failure
  }

  async finish(): Promise<void> {
    if (this.state !== 'done') {
      this.current?.destroy()
      this.failure ??= new MultipartError('the multipart body ended before its closing boundary')
    }
    await Promise.allSettled(this.handlers)
    this.throwIfFailed()
  }

  /** One parsing step; false when it needs more input. */
  private async step(): Promise<boolean> {
    if (this.state === 'preamble') return this.skipPreamble()
    if (this.state === 'after_delimiter') return this.afterDelimiter()
    if (this.state === 'headers') return await this.headers()
    if (this.state === 'body') return this.body()
    return false
  }

  private skipPreamble(): boolean {
    const at = this.buffer.indexOf(this.delimiter)
    if (at < 0) {
      this.buffer = this.buffer.subarray(Math.max(0, this.buffer.length - this.delimiter.length))
      return false
    }
    this.buffer = this.buffer.subarray(at + this.delimiter.length)
    this.state = 'after_delimiter'
    return true
  }

  private afterDelimiter(): boolean {
    if (this.buffer.length < 2) return false
    if (this.buffer[0] === 0x2d && this.buffer[1] === 0x2d) {
      this.state = 'done'
      return false
    }
    if (!this.buffer.subarray(0, 2).equals(CRLF)) throw new MultipartError('a malformed multipart boundary')
    this.buffer = this.buffer.subarray(2)
    this.state = 'headers'
    return true
  }

  /** Parts are handed on one at a time: a part's handler starts once the previous part's handler is done. */
  private async headers(): Promise<boolean> {
    const end = this.buffer.indexOf(HEADER_END)
    if (end < 0) {
      if (this.buffer.length > MAX_HEADER_BYTES) throw new MultipartError('multipart part headers are too long')
      return false
    }
    await this.handlers.at(-1)
    if (this.failure !== null) return false
    const head = parseHead(this.buffer.subarray(0, end).toString('utf8'))
    this.buffer = this.buffer.subarray(end + HEADER_END.length)
    const stream = new PassThrough()
    this.current = stream
    this.handlers.push(
      this.handle(head, stream).catch((error: unknown) => {
        this.failure ??= error
        stream.destroy()
      }),
    )
    this.state = 'body'
    return true
  }

  private async body(): Promise<boolean> {
    const stream = this.current as PassThrough
    const at = this.buffer.indexOf(this.delimiter)
    if (at < 0) {
      const safe = this.buffer.length - this.delimiter.length
      if (safe > 0) {
        await write(stream, this.buffer.subarray(0, safe))
        this.buffer = this.buffer.subarray(safe)
      }
      return false
    }
    await write(stream, this.buffer.subarray(0, at))
    stream.end()
    this.current = null
    this.buffer = this.buffer.subarray(at + this.delimiter.length)
    this.state = 'after_delimiter'
    return true
  }
}

/** Writes to a part's stream, waiting while its consumer is behind; a consumer that gave up takes nothing more. */
async function write(stream: PassThrough, data: Buffer): Promise<void> {
  if (data.length === 0 || stream.destroyed) return
  if (stream.write(data)) return
  // The listener of the event that did not happen is removed, so a long upload does not pile them up.
  const settled = new AbortController()
  try {
    await Promise.race([once(stream, 'drain', { signal: settled.signal }), once(stream, 'close', { signal: settled.signal })])
  } finally {
    settled.abort()
  }
}

function parseHead(text: string): PartHead {
  const headers = new Map<string, string>()
  for (const line of text.split('\r\n')) {
    const colon = line.indexOf(':')
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim())
  }
  const disposition = headers.get('content-disposition') ?? ''
  const name = /\bname="([^"]*)"/i.exec(disposition)?.[1]
  if (name === undefined) throw new MultipartError('a multipart part has no name')
  return { name, filename: /\bfilename="([^"]*)"/i.exec(disposition)?.[1] ?? null, contentType: headers.get('content-type') ?? null }
}
