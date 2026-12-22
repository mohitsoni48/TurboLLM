// The harness's chat client view of one turn stream (media-generation/chat checks.md, Harness, "chat client"): a POST
// of the conversation message API, a /continue, or a GET of the turn stream (follow or reattach from a cursor), read
// frame by frame as it arrives, so a test can wait for one frame (a `part_added`, a `tool_call` awaiting approval)
// while the turn is still open. A refusal before the stream is kept as its JSON body. Waits count frames, never sleep.

/** One frame of the turn stream: its `id:` sequence number (when sent), event name and JSON data. */
export interface TurnFrame {
  seq: number | null
  event: string
  data: Record<string, unknown>
  at: number
}

type Waiter = { match: (f: TurnFrame) => boolean; resolve: (f: TurnFrame) => void }

const WAIT_DEADLINE_MS = 30_000

export class ChatTurn {
  readonly frames: TurnFrame[] = []
  /** The response head: its status and whether it is an event stream. */
  readonly opened: Promise<{ status: number; stream: boolean }>
  /** Settles when the stream ends, the request fails, or a JSON answer has been read. Never rejects. */
  readonly ended: Promise<void>
  status = 0
  /** The JSON body of an answer that is not a stream (a refusal, or a JSON reply). */
  json: Record<string, unknown> | null = null
  failure: unknown = null
  private settledFlag = false
  private readonly waiters = new Set<Waiter>()

  constructor(response: Promise<Response>) {
    let head!: (value: { status: number; stream: boolean }) => void
    this.opened = new Promise((resolve) => {
      head = resolve
    })
    this.ended = this.read(response, head).then(
      () => {
        this.settledFlag = true
      },
      (error: unknown) => {
        this.failure = error
        this.settledFlag = true
        head({ status: 0, stream: false })
      },
    )
  }

  /** `POST origin+path` with a JSON body (the conversation message API, /continue). */
  static post(origin: string, path: string, body: unknown, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}): ChatTurn {
    return new ChatTurn(
      fetch(`${origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...init.headers },
        body: JSON.stringify(body),
        signal: init.signal,
      }),
    )
  }

  /** `GET origin+path` of a turn stream (follow or reattach). */
  static get(origin: string, path: string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}): ChatTurn {
    return new ChatTurn(fetch(`${origin}${path}`, { headers: { accept: 'text/event-stream', ...init.headers }, signal: init.signal }))
  }

  get settled(): boolean {
    return this.settledFlag
  }

  /** Frames named `event`. */
  named(event: string): TurnFrame[] {
    return this.frames.filter((f) => f.event === event)
  }

  /** The first frame already received or still to come that `match` accepts; fails at the deadline. */
  waitFor(match: (f: TurnFrame) => boolean, what: string, deadlineMs = WAIT_DEADLINE_MS): Promise<TurnFrame> {
    const seen = this.frames.find(match)
    if (seen) return Promise.resolve(seen)
    return new Promise<TurnFrame>((resolve, reject) => {
      const waiter: Waiter = {
        match,
        resolve: (f) => {
          clearTimeout(timer)
          resolve(f)
        },
      }
      const timer = setTimeout(() => {
        this.waiters.delete(waiter)
        reject(new Error(`no turn frame for "${what}" within ${deadlineMs} ms; received: [${this.frames.map((f) => f.event).join(', ')}]${this.json ? ` json ${JSON.stringify(this.json)}` : ''}`))
      }, deadlineMs)
      this.waiters.add(waiter)
      void this.ended.then(() => {
        if (!this.waiters.has(waiter)) return
        this.waiters.delete(waiter)
        clearTimeout(timer)
        reject(new Error(`the turn ended with no frame for "${what}"; received: [${this.frames.map((f) => f.event).join(', ')}]${this.json ? ` json ${JSON.stringify(this.json)}` : ''}`))
      })
    })
  }

  /** The first frame named `event`. */
  waitForEvent(event: string, deadlineMs = WAIT_DEADLINE_MS): Promise<TurnFrame> {
    return this.waitFor((f) => f.event === event, event, deadlineMs)
  }

  /** Resolves when the turn has ended, failing at the deadline. */
  async finished(deadlineMs = WAIT_DEADLINE_MS): Promise<this> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`the turn did not end within ${deadlineMs} ms; frames: [${this.frames.map((f) => f.event).join(', ')}]`)), deadlineMs)
    })
    try {
      await Promise.race([this.ended, deadline])
    } finally {
      clearTimeout(timer)
    }
    return this
  }

  /** The reply text the stream carried: the `done` frame's message content, else the concatenated deltas. */
  replyText(): string {
    const done = this.named('done').at(-1)?.data.message as { content?: string } | undefined
    if (done?.content !== undefined) return done.content
    return this.named('delta')
      .map((f) => String(f.data.delta ?? ''))
      .join('')
  }

  private async read(response: Promise<Response>, head: (value: { status: number; stream: boolean }) => void): Promise<void> {
    const res = await response
    this.status = res.status
    const stream = (res.headers.get('content-type') ?? '').includes('text/event-stream')
    head({ status: res.status, stream })
    if (!stream || !res.body) {
      const text = await res.text()
      this.json = parseObject(text)
      return
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let split = buffer.indexOf('\n\n')
      while (split >= 0) {
        this.take(buffer.slice(0, split))
        buffer = buffer.slice(split + 2)
        split = buffer.indexOf('\n\n')
      }
    }
    if (buffer.trim()) this.take(buffer)
  }

  private take(block: string): void {
    let event = 'message'
    let seq: number | null = null
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
      else if (line.startsWith('id:')) seq = Number(line.slice(3).trim())
    }
    if (data.length === 0) return
    const frame: TurnFrame = { seq, event, data: parseObject(data.join('\n')) ?? {}, at: Date.now() }
    this.frames.push(frame)
    for (const waiter of [...this.waiters]) {
      if (!waiter.match(frame)) continue
      this.waiters.delete(waiter)
      waiter.resolve(frame)
    }
  }
}

function parseObject(text: string): Record<string, unknown> | null {
  if (!text) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { value: parsed }
  } catch (error) {
    if (error instanceof SyntaxError) return { raw: text.slice(0, 400) }
    throw error
  }
}
