// An event stream answer read frame by frame, as the corpus records frames: `{event, id, data}` (id null when the
// frame has none, data parsed as JSON where it is JSON) and `{comment}` for a comment line such as `: keepalive`.
import type { Frame } from './judges'

const DEFAULT_DEADLINE_MS = 30_000

export class SseReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  private readonly decoder = new TextDecoder()
  private buffer = ''
  private done = false
  private pending: ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]> | null = null
  readonly frames: Frame[] = []

  constructor(
    readonly response: Response,
    private readonly abort?: AbortController,
  ) {
    if (!response.body) throw new Error(`the answer (${response.status}) has no body to read frames from`)
    this.reader = response.body.getReader()
  }

  get ended(): boolean {
    return this.done && !this.buffer.includes('\n\n')
  }

  /** The next frame, or null once the stream has ended. Fails when none arrives within `deadlineMs`. */
  async next(deadlineMs = DEFAULT_DEADLINE_MS): Promise<Frame | null> {
    for (;;) {
      const frame = this.parseOne()
      if (frame) {
        this.frames.push(frame)
        return frame
      }
      if (this.done) return null
      await this.readMore(deadlineMs)
    }
  }

  /** The next `count` frames; fails when the stream ends before. */
  async take(count: number, deadlineMs = DEFAULT_DEADLINE_MS): Promise<Frame[]> {
    const taken: Frame[] = []
    while (taken.length < count) {
      const frame = await this.next(deadlineMs)
      if (!frame) throw new Error(`the stream ended after ${taken.length} of ${count} frames: ${JSON.stringify(this.frames)}`)
      taken.push(frame)
    }
    return taken
  }

  /** Every frame up to the stream's end. */
  async rest(deadlineMs = DEFAULT_DEADLINE_MS): Promise<Frame[]> {
    const read: Frame[] = []
    for (let frame = await this.next(deadlineMs); frame; frame = await this.next(deadlineMs)) read.push(frame)
    return read
  }

  /** Frames up to and including the first `event` frame. */
  async until(event: string, deadlineMs = DEFAULT_DEADLINE_MS): Promise<Frame[]> {
    const read: Frame[] = []
    for (;;) {
      const frame = await this.next(deadlineMs)
      if (!frame) throw new Error(`the stream ended before a ${event} frame: ${JSON.stringify(this.frames)}`)
      read.push(frame)
      if ('event' in frame && frame.event === event) return read
    }
  }

  /** Whether the stream ends (rather than sending a frame) within `deadlineMs`. */
  async endsWithin(deadlineMs: number): Promise<{ ended: boolean; framesAfter: Frame[] }> {
    const framesAfter: Frame[] = []
    try {
      for (let frame = await this.next(deadlineMs); frame; frame = await this.next(deadlineMs)) framesAfter.push(frame)
      return { ended: true, framesAfter }
    } catch (error) {
      if (error instanceof StreamDeadline) return { ended: false, framesAfter }
      throw error
    }
  }

  /** Closes the answer from the client's side, as a page leaving does. */
  close(): void {
    this.abort?.abort()
    this.reader.cancel().catch(() => undefined)
  }

  private parseOne(): Frame | null {
    for (;;) {
      const end = this.buffer.indexOf('\n\n')
      if (end < 0) return null
      const block = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 2)
      const frame = parseBlock(block)
      if (frame) return frame
    }
  }

  private async readMore(deadlineMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new StreamDeadline(deadlineMs, this.frames)), deadlineMs)
    })
    try {
      // A read that lost the race to the deadline stays pending and is used by the next readMore: its chunk is never
      // dropped.
      this.pending ??= this.reader.read()
      const { done, value } = await Promise.race([this.pending, deadline])
      this.pending = null
      if (done) this.done = true
      else this.buffer += this.decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    } catch (error) {
      if (error instanceof StreamDeadline) throw error
      this.pending = null
      this.done = true
    } finally {
      clearTimeout(timer)
    }
  }
}

export class StreamDeadline extends Error {
  constructor(deadlineMs: number, frames: Frame[]) {
    super(`no frame and no end within ${deadlineMs} ms after ${JSON.stringify(frames)}`)
  }
}

function parseBlock(block: string): Frame | null {
  let event = 'message'
  let id: string | null = null
  const data: string[] = []
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) return { comment: line.slice(1).trim() }
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') event = value
    else if (field === 'id') id = value
    else if (field === 'data') data.push(value)
  }
  if (!data.length && id === null && event === 'message') return null
  return { event, id, data: parseData(data.join('\n')) }
}

function parseData(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return text
    throw error
  }
}

/** Numbered frames only (an `id` of their own). */
export function numbered(frames: Frame[]): { event: string; id: string; data: unknown }[] {
  return frames.filter((frame): frame is { event: string; id: string; data: unknown } => 'event' in frame && frame.id !== null)
}

/** Frames of `event`. */
export function framesOf(frames: Frame[], event: string): { event: string; id: string | null; data: unknown }[] {
  return frames.filter((frame): frame is { event: string; id: string | null; data: unknown } => 'event' in frame && frame.event === event)
}
