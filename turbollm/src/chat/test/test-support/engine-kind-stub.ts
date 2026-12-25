// The engine-kind stub of chat-engine-fixes (specs/chat-engine-fixes/validation/checks.md, Harness): an in-process
// OpenAI-compatible chat engine on loopback whose replies are scripted per request as reasoning chunks, text chunks and
// tool calls, each counted as the tokens it declares. A request that names no `max_tokens` ends after `defaultCap`
// tokens with `finish_reason: "length"` wherever its script is, as mlx-lm's server does with its 512 default; one that
// names `max_tokens` ends after that many. It reads only `max_tokens` (contract:chef-reply-length-field). It records
// every request body in order, so the reply length, the key it is sent under and `tool_choice` (the extra pass sends
// "none") can be read. Its clock moves only when a request scripted with `durationMs` ends (`onDuration`), so a test
// controls the turn's time without sleeping. For flow:chef-stop-closes-engine it also records, on the real monotonic
// clock, when the daemon closed a request's connection before the stub ended it (`closedAt`), and can hold a request
// before answering its headers (`holdBeforeHeaders`) or after them with nothing streamed (a first `hold` step).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** One step of a scripted reply. */
export type EngineStep =
  /** `tokens` reasoning chunks in mlx-lm's `delta.reasoning` field, one token each. */
  | { reasoning: number }
  /** One content chunk, one token. */
  | { text: string }
  | { call: string; args: Record<string, unknown>; id?: string }
  /** Streams nothing more until the test releases the request (`release`). */
  | { hold: true }
  /** A stream chunk carrying an engine error, as llama.cpp sends one mid-stream. */
  | { engineError: string }

/** The usage a request's final chunk reports; cached tokens go in `prompt_tokens_details`, where the daemon reads them. */
export interface StubUsage {
  prompt_tokens: number
  completion_tokens: number
  cached_tokens?: number
}

/** llama.cpp's `timings` (real mlx-lm sends none). */
export interface StubTimings {
  prompt_n: number
  predicted_n: number
  predicted_per_second: number
  prompt_per_second: number
  prompt_ms?: number
  predicted_ms?: number
}

/** The answer to one request. */
export interface EngineReply {
  steps: EngineStep[]
  usage?: StubUsage
  timings?: StubTimings | null
  /** How long the request takes on the test's clock, added when it ends. */
  durationMs?: number
  /** Refuse the request with this HTTP status and JSON body instead of streaming. */
  refuse?: { status: number; body: unknown }
  /** Answer nothing, not even the headers, until the test releases the request or the daemon closes it. */
  holdBeforeHeaders?: true
}

/** One request the stub received. */
export interface EngineRequest {
  body: Record<string, unknown>
  /** How the request ended: `length` when the cap cut it, else `stop` or `tool_calls`. */
  finish: string
  /** Tokens streamed (reasoning and text chunks). */
  streamedTokens: number
  /** Whether the response headers were sent. */
  headersSent: boolean
  /** When (performance.now()) the daemon closed the connection before the stub ended the request; unset otherwise. */
  closedAt?: number
}

export interface EngineKindStubOptions {
  /** The reply length a request naming no `max_tokens` gets (mlx-lm 0.31: 512). */
  defaultCap?: number
  /** Called with a finished request's `durationMs`, to move the test's clock. */
  onDuration?: (ms: number) => void
}

export class EngineKindStub {
  readonly requests: EngineRequest[] = []
  private readonly replies: EngineReply[] = []
  private readonly held = new Set<() => void>()
  private readonly waiters = new Set<{ count: number; resolve: () => void }>()
  private readonly watchers = new Set<() => void>()
  private server: Server | null = null
  private port = 0

  constructor(private readonly options: EngineKindStubOptions = {}) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  async start(): Promise<this> {
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        if (!res.headersSent) res.writeHead(500)
        res.end(String(error))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    this.port = (server.address() as AddressInfo).port
    this.server = server
    return this
  }

  async stop(): Promise<void> {
    this.release()
    const server = this.server
    this.server = null
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  /** Queues the answer to the next request (one per round of a turn, then the extra pass). */
  next(...replies: EngineReply[]): this {
    this.replies.push(...replies)
    return this
  }

  /** Replies not yet used. */
  pending(): number {
    return this.replies.length
  }

  /** Lets every held request go on. */
  release(): void {
    for (const go of [...this.held]) go()
    this.held.clear()
  }

  /** Resolves once `count` requests have arrived in total, or fails at the deadline. */
  waitForRequests(count: number, deadlineMs = 15_000): Promise<void> {
    if (this.requests.length >= count) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const waiter = {
        count,
        resolve: () => {
          clearTimeout(timer)
          resolve()
        },
      }
      const timer = setTimeout(() => {
        this.waiters.delete(waiter)
        reject(new Error(`engine-kind stub: ${this.requests.length} of ${count} requests within ${deadlineMs} ms`))
      }, deadlineMs)
      this.waiters.add(waiter)
    })
  }

  /** Resolves once `condition` holds for the stub's requests, checked at every change of them, or fails at the
   *  deadline (real clock) naming `what`. */
  waitUntil(condition: (requests: readonly EngineRequest[]) => boolean, what: string, deadlineMs = 10_000): Promise<void> {
    if (condition(this.requests)) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const check = () => {
        if (!condition(this.requests)) return
        clearTimeout(timer)
        this.watchers.delete(check)
        resolve()
      }
      const timer = setTimeout(() => {
        this.watchers.delete(check)
        reject(new Error(`engine-kind stub: ${what} did not happen within ${deadlineMs} ms`))
      }, deadlineMs)
      this.watchers.add(check)
    })
  }

  /** The bodies of every chat request, in order. */
  bodies(): Record<string, unknown>[] {
    return this.requests.map((r) => r.body)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = await readBody(req)
    if (req.method !== 'POST' || !(req.url ?? '').includes('/v1/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    const body = JSON.parse(raw) as Record<string, unknown>
    const request: EngineRequest = { body, finish: '', streamedTokens: 0, headersSent: false }
    this.requests.push(request)
    res.on('close', () => {
      if (!res.writableEnded) request.closedAt = performance.now()
      this.changed()
    })
    for (const waiter of [...this.waiters]) {
      if (this.requests.length < waiter.count) continue
      this.waiters.delete(waiter)
      waiter.resolve()
    }
    const reply = this.replies.shift() ?? { steps: [{ text: 'unscripted reply' }] }
    if (reply.refuse) {
      request.finish = 'refused'
      res.writeHead(reply.refuse.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply.refuse.body))
      return
    }
    this.changed()
    if (reply.holdBeforeHeaders) await this.holdUntilReleased(() => request.closedAt !== undefined)
    if (request.closedAt !== undefined) return
    if (body.stream === false) return this.answerWhole(res, request, reply)
    await this.answerStreamed(res, request, reply)
  }

  private changed(): void {
    for (const check of [...this.watchers]) check()
  }

  private replyLimit(body: Record<string, unknown>): number {
    return typeof body.max_tokens === 'number' ? body.max_tokens : (this.options.defaultCap ?? Number.POSITIVE_INFINITY)
  }

  private async answerStreamed(res: ServerResponse, request: EngineRequest, reply: EngineReply): Promise<void> {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.flushHeaders()
    request.headersSent = true
    this.changed()
    const closed = () => request.closedAt !== undefined
    const limit = this.replyLimit(request.body)
    const calls: { id: string; name: string; args: string }[] = []
    let cut = false
    const spend = (): boolean => {
      if (request.streamedTokens >= limit) {
        cut = true
        return false
      }
      request.streamedTokens++
      this.changed()
      return true
    }
    steps: for (const step of reply.steps) {
      if (closed()) return
      if ('reasoning' in step) {
        for (let i = 0; i < step.reasoning; i++) {
          if (!spend()) break steps
          res.write(chunk({ reasoning: 'r ' }, null))
        }
      } else if ('text' in step) {
        if (!spend()) break
        res.write(chunk({ content: step.text }, null))
      } else if ('call' in step) {
        calls.push({ id: step.id ?? `call_stub_${this.requests.length}_${calls.length}`, name: step.call, args: JSON.stringify(step.args) })
      } else if ('hold' in step) {
        await this.holdUntilReleased(closed)
      } else {
        res.write(`data: ${JSON.stringify({ error: { message: step.engineError } })}\n\n`)
        request.finish = 'error'
        res.end()
        return
      }
    }
    if (closed()) return
    if (!cut) {
      calls.forEach((call, index) => {
        res.write(chunk({ tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: call.args } }] }, null))
      })
    }
    request.finish = cut ? 'length' : calls.length > 0 ? 'tool_calls' : 'stop'
    if (reply.durationMs) this.options.onDuration?.(reply.durationMs)
    res.write(chunk({}, request.finish, reply.timings ?? undefined))
    if (reply.usage) res.write(usageChunk(reply.usage))
    res.end('data: [DONE]\n\n')
  }

  /** A whole (non-streamed) answer: the text steps joined, cut at the reply limit. */
  private answerWhole(res: ServerResponse, request: EngineRequest, reply: EngineReply): void {
    const limit = this.replyLimit(request.body)
    const texts = reply.steps.flatMap((s) => ('text' in s ? [s.text] : [])).slice(0, limit)
    request.streamedTokens = texts.length
    request.finish = 'stop'
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        id: 'stub',
        object: 'chat.completion',
        created: 1,
        model: 'stub',
        choices: [{ index: 0, message: { role: 'assistant', content: texts.join('') }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: texts.length, total_tokens: texts.length + 1 },
      }),
    )
  }

  /** Waits until the test releases held requests or the daemon closes this one. */
  private holdUntilReleased(isClosed: () => boolean): Promise<void> {
    if (isClosed()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const go = () => {
        this.held.delete(go)
        this.watchers.delete(onClose)
        resolve()
      }
      const onClose = () => {
        if (isClosed()) go()
      }
      this.held.add(go)
      this.watchers.add(onClose)
    })
  }
}

function chunk(delta: Record<string, unknown>, finish: string | null, timings?: StubTimings): string {
  return `data: ${JSON.stringify({ id: 'stub', object: 'chat.completion.chunk', created: 1, model: 'stub', choices: [{ index: 0, delta, finish_reason: finish }], ...(timings ? { timings } : {}) })}\n\n`
}

function usageChunk(usage: StubUsage): string {
  const { cached_tokens, ...counts } = usage
  const wire = {
    ...counts,
    total_tokens: usage.prompt_tokens + usage.completion_tokens,
    ...(cached_tokens !== undefined ? { prompt_tokens_details: { cached_tokens } } : {}),
  }
  return `data: ${JSON.stringify({ id: 'stub', object: 'chat.completion.chunk', created: 1, model: 'stub', choices: [], usage: wire })}\n\n`
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
