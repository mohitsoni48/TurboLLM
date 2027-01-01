// The harness's http client (checks.md, Harness) for held /v1 requests: a raw HTTP/1.1 request on loopback that records
// when the status line and headers arrived, every body byte with its arrival time, and who ended the exchange. It sets
// no timeout of its own; `abort` closes the connection from the client side at a moment the test chooses. Frames of an
// event stream are split into comment lines, data lines and named events.
import { request as httpRequest, type IncomingMessage } from 'node:http'

export interface WireChunk {
  at: number
  text: string
}

export interface WireFrame {
  at: number
  /** `comment` for a block of only `:` lines, `data` for an unnamed data frame, else the event name. */
  kind: string
  data: string | null
}

/** One request as it goes. */
export class WireRequest {
  readonly startedAt = performance.now()
  status: number | null = null
  headers: Record<string, string | string[] | undefined> = {}
  headAt: number | null = null
  readonly chunks: WireChunk[] = []
  endedAt: number | null = null
  /** Who ended it: the server finishing the answer, the client aborting, or an error. */
  ending: 'answered' | 'client_aborted' | 'error' | null = null
  error: Error | null = null
  readonly head: Promise<void>
  readonly done: Promise<void>
  private readonly req: ReturnType<typeof httpRequest>
  private aborted = false

  constructor(origin: string, method: string, path: string, body: unknown, headers: Record<string, string> = {}) {
    const url = new URL(path, origin)
    let headSeen!: () => void
    let finished!: () => void
    this.head = new Promise<void>((resolve) => {
      headSeen = resolve
    })
    this.done = new Promise<void>((resolve) => {
      finished = resolve
    })
    const payload = body === undefined ? undefined : JSON.stringify(body)
    this.req = httpRequest(
      { host: url.hostname, port: url.port, path: url.pathname + url.search, method, headers: { ...(payload ? { 'content-type': 'application/json' } : {}), ...headers } },
      (res: IncomingMessage) => {
        this.status = res.statusCode ?? 0
        this.headers = res.headers
        this.headAt = performance.now()
        headSeen()
        res.setEncoding('utf8')
        res.on('data', (text: string) => this.chunks.push({ at: performance.now(), text }))
        res.on('end', () => this.finish('answered', finished))
        res.on('error', (error) => this.finish(this.aborted ? 'client_aborted' : 'error', finished, error))
        res.on('close', () => this.finish(this.aborted ? 'client_aborted' : 'answered', finished))
      },
    )
    this.req.on('error', (error) => {
      headSeen()
      this.finish(this.aborted ? 'client_aborted' : 'error', finished, error)
    })
    if (payload) this.req.write(payload)
    this.req.end()
  }

  get settled(): boolean {
    return this.endedAt !== null
  }

  get text(): string {
    return this.chunks.map((c) => c.text).join('')
  }

  json(): Record<string, unknown> {
    return JSON.parse(this.text) as Record<string, unknown>
  }

  /** The content type of the answer, without parameters. */
  contentType(): string {
    return String(this.headers['content-type'] ?? '').split(';')[0].trim()
  }

  /** Milliseconds from the request's start to its status line, or null while none arrived. */
  headDelayMs(): number | null {
    return this.headAt === null ? null : this.headAt - this.startedAt
  }

  /** The event-stream frames received so far, each stamped with the arrival time of the chunk that completed it. */
  frames(): WireFrame[] {
    const frames: WireFrame[] = []
    let buffer = ''
    for (const chunk of this.chunks) {
      buffer += chunk.text
      let end = buffer.indexOf('\n\n')
      while (end >= 0) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const frame = parseFrame(block, chunk.at)
        if (frame) frames.push(frame)
        end = buffer.indexOf('\n\n')
      }
    }
    return frames
  }

  /** Closes the connection from the client side. */
  abort(): void {
    this.aborted = true
    this.req.destroy()
  }

  describe(): string {
    return `status ${this.status ?? 'none'} ${this.ending ?? 'open'}: ${this.text.slice(0, 400)}`
  }

  private finish(ending: WireRequest['ending'], finished: () => void, error?: Error): void {
    if (this.endedAt !== null) return
    this.endedAt = performance.now()
    this.ending = ending
    this.error = error ?? null
    finished()
  }
}

function parseFrame(block: string, at: number): WireFrame | null {
  const lines = block.split('\n').filter((line) => line.length > 0)
  if (lines.length === 0) return null
  if (lines.every((line) => line.startsWith(':'))) return { at, kind: 'comment', data: null }
  let kind = 'data'
  const data: string[] = []
  for (const line of lines) {
    if (line.startsWith('event:')) kind = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  return { at, kind, data: data.length > 0 ? data.join('\n') : null }
}

/** The largest gap in milliseconds between `from` and the first frame, between consecutive frames, and from the last
 *  frame to `until`. */
export function largestGapMs(frames: readonly WireFrame[], from: number, until: number): number {
  const times = [from, ...frames.map((f) => f.at).filter((at) => at <= until), until]
  let largest = 0
  for (let i = 1; i < times.length; i++) largest = Math.max(largest, times[i] - times[i - 1])
  return largest
}
