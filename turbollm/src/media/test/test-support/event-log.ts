// The harness's event log (checks.md, Harness): every event one subscriber of the daemon event channel receives,
// with its receive time. Waits count events, never sleep: `waitFor` resolves on the event that satisfies it and
// fails at a deadline.

export interface ReceivedEvent {
  event: string
  data: Record<string, unknown>
  at: number
}

type Waiter = { match: (e: ReceivedEvent) => boolean; resolve: (e: ReceivedEvent) => void }

/** One subscriber of `GET <prefix>/events`, reading its Server-Sent Events into a list. */
export class EventLog {
  readonly events: ReceivedEvent[] = []
  private readonly waiters = new Set<Waiter>()
  private readonly abort = new AbortController()
  private paused: Promise<void> | null = null
  private resume: (() => void) | null = null
  readonly opened: Promise<number>

  /** `source` is the channel's URL, fetched with `headers`, or a function opening the stream on any other path (a
   *  remote credential through the daemon's ingress) with the log's own abort signal. */
  constructor(
    source: string | ((signal: AbortSignal) => Promise<Response>),
    headers: Record<string, string> = {},
    private readonly now: () => number = Date.now,
  ) {
    const open =
      typeof source === 'string'
        ? (signal: AbortSignal) => fetch(source, { headers: { accept: 'text/event-stream', ...headers }, signal })
        : source
    this.opened = this.read(open)
  }

  /** Subscribes to the daemon event channel of `origin` (owner on loopback unless `headers` carry a credential). */
  static subscribe(origin: string, headers: Record<string, string> = {}, path = '/api/v1/events'): EventLog {
    return new EventLog(`${origin}${path}`, headers)
  }

  named(name: string): ReceivedEvent[] {
    return this.events.filter((e) => e.event === name)
  }

  /** Events of one job (`mgen.job` with `data.id === jobId`). */
  forJob(jobId: string): ReceivedEvent[] {
    return this.events.filter((e) => e.event === 'mgen.job' && e.data.id === jobId)
  }

  /** The first event already received or still to come that `match` accepts, or a failure at `deadlineMs`. */
  waitFor(match: (e: ReceivedEvent) => boolean, what: string, deadlineMs = 15_000): Promise<ReceivedEvent> {
    const seen = this.events.find(match)
    if (seen) return Promise.resolve(seen)
    return new Promise<ReceivedEvent>((resolve, reject) => {
      const waiter: Waiter = {
        match,
        resolve: (e) => {
          clearTimeout(timer)
          resolve(e)
        },
      }
      const timer = setTimeout(() => {
        this.waiters.delete(waiter)
        const names = this.events.map((e) => e.event).join(', ')
        reject(new Error(`no event for "${what}" within ${deadlineMs} ms; received: [${names}]`))
      }, deadlineMs)
      this.waiters.add(waiter)
    })
  }

  /** The end event of a job (`mgen.job` carrying `end`). */
  waitForEnd(jobId: string, deadlineMs = 15_000): Promise<ReceivedEvent> {
    return this.waitFor((e) => e.event === 'mgen.job' && e.data.id === jobId && e.data.end != null, `end of ${jobId}`, deadlineMs)
  }

  /** Stops reading the stream without closing it (a stalled subscriber); `resumeReading` continues. */
  stall(): void {
    this.paused ??= new Promise<void>((resolve) => {
      this.resume = resolve
    })
  }

  resumeReading(): void {
    this.resume?.()
    this.paused = null
    this.resume = null
  }

  close(): void {
    this.abort.abort()
  }

  private async read(open: (signal: AbortSignal) => Promise<Response>): Promise<number> {
    const res = await open(this.abort.signal)
    if (!res.ok || !res.body) return res.status
    void this.pump(res.body.getReader()).catch((error: unknown) => {
      if (!this.abort.signal.aborted) throw error
    })
    return res.status
  }

  private async pump(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      if (this.paused !== null) await this.paused
      const { done, value } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      let split = buffer.indexOf('\n\n')
      while (split >= 0) {
        this.take(buffer.slice(0, split))
        buffer = buffer.slice(split + 2)
        split = buffer.indexOf('\n\n')
      }
    }
  }

  private take(block: string): void {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (data.length === 0) return
    const received: ReceivedEvent = { event, data: parseData(data.join('\n')), at: this.now() }
    this.events.push(received)
    for (const waiter of this.waiters) {
      if (!waiter.match(received)) continue
      this.waiters.delete(waiter)
      waiter.resolve(received)
    }
  }
}

function parseData(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { value: parsed }
  } catch (error) {
    if (error instanceof SyntaxError) return { raw: text }
    throw error
  }
}
