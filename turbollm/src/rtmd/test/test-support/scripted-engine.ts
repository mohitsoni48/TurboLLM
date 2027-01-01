// The harness's scripted engine (route-modules checks.md, Harness): an in-process OpenAI-compatible chat engine on a
// free loopback port. Each request is told apart by kind (a streamed turn, a title call, a memory extraction, any
// other whole answer) and answered from the next script queued for its kind, else from the kind's default. A script
// is a fixed list of frames (text deltas, a reasoning delta, one tool call) with named pauses the test releases, or a
// failure: refuse the connection, reset it mid-answer, or answer a non-2xx status with a JSON error body. Every
// request is recorded with its kind and time. Nothing here sleeps: a pause waits for its release.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type RequestKind = 'turn' | 'title' | 'memory' | 'other'

export type Step =
  | { text: string }
  | { reasoning: string }
  | { toolCall: { name: string; args: Record<string, unknown>; id?: string } }
  /** Waits here, the reply still open, until `release(name)`. */
  | { pause: string }

export type Script =
  | { steps: Step[] }
  /** The connection is closed before any answer: the daemon's request fails as on a refused connection. */
  | { refuse: true }
  /** The answer starts, then the connection is reset. */
  | { reset: true }
  /** A non-2xx answer with a JSON error body. */
  | { status: number; message?: string }

export interface EngineRequest {
  kind: RequestKind
  at: number
  body: { messages?: { role: string; content: unknown }[]; stream?: boolean; tools?: unknown[] }
}

/** The reply every turn gets unless a test scripts another: six text frames. */
export const DEFAULT_TURN_STEPS: Step[] = [
  { text: 'One' },
  { text: ' two' },
  { text: ' three' },
  { text: ' four' },
  { text: ' five' },
  { text: ' six.' },
]
export const DEFAULT_TITLE = 'Scripted Title'

const TITLE_PROMPT = /Generate a concise 3-6 word title/
const MEMORY_PROMPT = /Extract any durable personal facts/

export class ScriptedEngine {
  readonly requests: EngineRequest[] = []
  private readonly queued = new Map<RequestKind, Script[]>()
  private readonly defaults = new Map<RequestKind, Script>([
    ['turn', { steps: DEFAULT_TURN_STEPS }],
    ['title', { steps: [{ text: DEFAULT_TITLE }] }],
    ['memory', { steps: [{ text: 'NONE' }] }],
    ['other', { steps: [{ text: 'A summary of the earlier turns.' }] }],
  ])
  private readonly paused = new Map<string, () => void>()
  private readonly pauseWaiters = new Map<string, () => void>()
  private readonly released = new Set<string>()
  private server: Server | null = null
  private calls = 0

  url = ''

  static async start(): Promise<ScriptedEngine> {
    const engine = new ScriptedEngine()
    const server = createServer((req, res) => {
      engine.answer(req, res).catch((error: unknown) => {
        if (!res.headersSent) res.writeHead(500)
        res.end(String(error))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    engine.server = server
    engine.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return engine
  }

  async stop(): Promise<void> {
    for (const name of [...this.paused.keys()]) this.release(name)
    const server = this.server
    this.server = null
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  /** Answers the next request of `kind` with `script` (scripts of one kind queue up in order). */
  next(kind: RequestKind, script: Script): this {
    const list = this.queued.get(kind) ?? []
    list.push(script)
    this.queued.set(kind, list)
    return this
  }

  /** Answers every later request of `kind` that has no queued script with `script`. */
  always(kind: RequestKind, script: Script): this {
    this.defaults.set(kind, script)
    return this
  }

  /** Lets the reply waiting at pause `name` go on (now, or when it gets there). */
  release(name: string): void {
    this.released.add(name)
    const go = this.paused.get(name)
    this.paused.delete(name)
    go?.()
  }

  /** Resolves once a reply is waiting at pause `name`. */
  reached(name: string): Promise<void> {
    if (this.paused.has(name)) return Promise.resolve()
    return new Promise((resolve) => this.pauseWaiters.set(name, resolve))
  }

  /** Requests of `kind` received so far. */
  received(kind: RequestKind): EngineRequest[] {
    return this.requests.filter((request) => request.kind === kind)
  }

  /** The message the daemon's own fetch gives for a request the engine refuses: what a log line must carry. */
  async refusedRequestMessage(): Promise<string> {
    this.next('other', { refuse: true })
    const probe = { method: 'POST', body: '{"stream":false,"messages":[]}', signal: AbortSignal.timeout(10_000) }
    const error = await fetch(`${this.url}/v1/chat/completions`, probe).then(
      () => null,
      (failure: unknown) => failure,
    )
    this.requests.pop()
    if (!(error instanceof Error)) throw new Error('the scripted engine did not refuse the probe request')
    return error.message
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = await readBody(req)
    if (req.method !== 'POST' || !(req.url ?? '').startsWith('/v1/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    const body = JSON.parse(raw) as EngineRequest['body']
    const kind = kindOf(body)
    this.requests.push({ kind, at: Date.now(), body })
    const script = this.queued.get(kind)?.shift() ?? (this.defaults.get(kind) as Script)
    if ('refuse' in script) return void req.socket.destroy()
    if ('status' in script) return jsonAnswer(res, script.status, { error: { message: script.message ?? `engine refused with ${script.status}`, code: script.status } })
    if ('reset' in script) {
      res.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' })
      res.write(body.stream ? chunk({ content: 'cut' }, null) : '{"choices":')
      return void req.socket.destroy()
    }
    if (body.stream) return this.streamed(req, res, script.steps)
    await this.whole(res, script.steps)
  }

  private async streamed(req: IncomingMessage, res: ServerResponse, steps: Step[]): Promise<void> {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    let closed = false
    req.on('close', () => {
      closed = true
    })
    const calls: { id: string; name: string; args: string }[] = []
    for (const step of steps) {
      if (closed) return
      if ('pause' in step) await this.waitAt(step.pause)
      else if ('text' in step) res.write(chunk({ role: 'assistant', content: step.text }, null))
      else if ('reasoning' in step) res.write(chunk({ reasoning_content: step.reasoning }, null))
      else calls.push({ id: step.toolCall.id ?? `call_rtmd_${++this.calls}`, name: step.toolCall.name, args: JSON.stringify(step.toolCall.args) })
    }
    if (closed) return
    calls.forEach((call, index) => {
      res.write(chunk({ tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: call.args } }] }, null))
    })
    res.write(chunk({}, calls.length ? 'tool_calls' : 'stop'))
    res.end('data: [DONE]\n\n')
  }

  private async whole(res: ServerResponse, steps: Step[]): Promise<void> {
    for (const step of steps) if ('pause' in step) await this.waitAt(step.pause)
    const text = steps.flatMap((step) => ('text' in step ? [step.text] : [])).join('')
    jsonAnswer(res, 200, {
      id: 'rtmd',
      object: 'chat.completion',
      created: 1,
      model: 'rtmd',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
  }

  private waitAt(name: string): Promise<void> {
    if (this.released.has(name)) return Promise.resolve()
    return new Promise((resolve) => {
      this.paused.set(name, resolve)
      this.pauseWaiters.get(name)?.()
      this.pauseWaiters.delete(name)
    })
  }
}

function kindOf(body: EngineRequest['body']): RequestKind {
  if (body.stream) return 'turn'
  const last = body.messages?.at(-1)
  const text = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '')
  if (TITLE_PROMPT.test(text)) return 'title'
  if (body.messages?.length === 1 && MEMORY_PROMPT.test(text)) return 'memory'
  return 'other'
}

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({ id: 'rtmd', object: 'chat.completion.chunk', created: 1, model: 'rtmd', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

function jsonAnswer(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (part: Buffer) => chunks.push(part))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
