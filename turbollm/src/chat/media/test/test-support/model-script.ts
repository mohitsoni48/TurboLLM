// The harness's model-script (media-generation/chat checks.md, Harness): a tool-capable chat model whose replies are
// scripted per engine request as an ordered list of text chunks and tool calls. It is an in-process OpenAI-compatible
// server; the stand-in llama-server the daemon's real Manager spawns (script-engine.ts) forwards every chat request
// here, so the daemon's swap unloads and reloads the model as it would a real one. It records every request with its
// arrival time: the messages, the tool definitions offered and the image bytes. A text chunk marked `hold` is streamed
// and then held, with the reply still open, until the test releases it; a whole (non-streamed) answer holding such a
// chunk is sent only once released.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** One step of a scripted engine reply. The daemon's stream parser holds back only an end that could start a tag
 *  (parser.ts, chat-engine-fixes CHEF-C-031), so text before a `hold` reaches the turn stream while held unless its
 *  end could start one. */
export type ScriptStep =
  | { text: string; hold?: boolean }
  | { call: string; args: Record<string, unknown>; id?: string }
  /** A call whose argument text is sent exactly as written, parseable or not (chat-engine-fixes CHEF-C-021). */
  | { call: string; argsText: string; id?: string }
  /** A whole (non-streamed) answer whose message `content` is sent as given, not as text, so reading the answer
   *  fails inside the daemon (chat-engine-fixes CHEF-C-043.1). Streamed answers never use it. */
  | { content: unknown }
  /** The final usage chunk a real engine streams when asked (`stream_options.include_usage`): the request's prompt
   *  size and the reply's length, counted at CHARS_PER_TOKEN characters a token (chat-engine-fixes CHEF-C-050.2). */
  | { usage: 'counted' }

/** The stand-in tokenizer of a `usage` step: about four characters of English text a token. */
const CHARS_PER_TOKEN = 4

export interface OfferedTool {
  name: string
  description?: string
  parameters: { type?: string; properties?: Record<string, unknown>; required?: string[] }
}

export interface EngineMessage {
  role: string
  content: unknown
  tool_call_id?: string
  tool_calls?: { id: string; function: { name: string; arguments: string } }[]
}

/** One chat request the model received. */
export interface ModelRequest {
  at: number
  messages: EngineMessage[]
  tools: OfferedTool[]
  /** The raw request body as text (searched for bytes in base64). */
  raw: string
  /** Decoded bytes of every image part (data URLs) in the request's messages. */
  images: Buffer[]
}

/** The reply to a request nobody scripted: plain text, so an unexpected request still ends its turn. */
export const UNSCRIPTED_REPLY = 'unscripted reply'

export class ModelScript {
  readonly requests: ModelRequest[] = []
  private readonly scripts: ScriptStep[][] = []
  private responder: ((request: ModelRequest) => ScriptStep[]) | null = null
  private readonly held = new Set<() => void>()
  private readonly waiters = new Set<{ count: number; resolve: () => void }>()
  private server: Server | null = null
  private callCount = 0
  port = 0

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  async start(): Promise<this> {
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        res.statusCode = 500
        res.end(String(error))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    this.port = (server.address() as AddressInfo).port
    this.server = server
    return this
  }

  async stop(): Promise<void> {
    this.releaseHeld()
    const server = this.server
    this.server = null
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  /** Scripts the reply to the next engine request (one per round of a turn; scripts queue up in order). */
  next(...steps: ScriptStep[]): this {
    this.scripts.push(steps)
    return this
  }

  /** Answers every request no queued script answers by what `respond` returns for it, so a model can react to the
   *  request (a model that calls a tool again whenever the request still offers it, contract:mgch-withheld-tools). */
  respondWith(respond: (request: ModelRequest) => ScriptStep[]): this {
    this.responder = respond
    return this
  }

  /** Scripted replies not yet used. */
  pendingScripts(): number {
    return this.scripts.length
  }

  /** Lets every held text chunk go on, so its reply ends. */
  releaseHeld(): void {
    for (const release of [...this.held]) release()
    this.held.clear()
  }

  /** Resolves once `count` requests have arrived in total, or fails at the deadline. */
  waitForRequests(count: number, deadlineMs = 30_000): Promise<void> {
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
        reject(new Error(`model-script: ${this.requests.length} of ${count} requests within ${deadlineMs} ms`))
      }, deadlineMs)
      this.waiters.add(waiter)
    })
  }

  /** Names of the tools offered on request `index` (default: the last). */
  offered(index = this.requests.length - 1): string[] {
    return (this.requests[index]?.tools ?? []).map((tool) => tool.name)
  }

  /** The tool results (role `tool` messages) of request `index` (default: the last), with their call IDs. */
  toolResults(index = this.requests.length - 1): { toolCallId: string; content: string }[] {
    return (this.requests[index]?.messages ?? [])
      .filter((m) => m.role === 'tool')
      .map((m) => ({ toolCallId: m.tool_call_id ?? '', content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }))
  }

  /** The tool result for call `toolCallId` in the last request that carries it, parsed as JSON when it is JSON. */
  toolResultFor(toolCallId: string): unknown {
    for (let i = this.requests.length - 1; i >= 0; i--) {
      const found = this.toolResults(i).find((r) => r.toolCallId === toolCallId)
      if (found) return parseMaybeJson(found.content)
    }
    return undefined
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = await readBody(req)
    if (req.method !== 'POST' || !(req.url ?? '').startsWith('/v1/chat/completions')) {
      res.statusCode = 404
      res.end('{}')
      return
    }
    const body = JSON.parse(raw) as { messages?: EngineMessage[]; tools?: { function: OfferedTool }[]; stream?: boolean }
    const messages = body.messages ?? []
    const request: ModelRequest = { at: Date.now(), messages, tools: (body.tools ?? []).map((t) => t.function), raw, images: imagesOf(messages) }
    this.requests.push(request)
    for (const waiter of [...this.waiters]) {
      if (this.requests.length < waiter.count) continue
      this.waiters.delete(waiter)
      waiter.resolve()
    }
    const steps = this.scripts.shift() ?? this.responder?.(request) ?? [{ text: UNSCRIPTED_REPLY }]
    if (body.stream === false) return this.answerWhole(req, res, steps)
    await this.answerStreamed(req, res, steps, messages)
  }

  private async answerStreamed(req: IncomingMessage, res: ServerResponse, steps: ScriptStep[], messages: EngineMessage[]): Promise<void> {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    let closed = false
    req.on('close', () => {
      closed = true
    })
    const calls: { id: string; name: string; args: string }[] = []
    for (const step of steps) {
      if (closed) return
      if ('text' in step) {
        res.write(chunk({ role: 'assistant', content: step.text }, null))
        if (step.hold) await this.holdUntilReleased(() => closed)
        continue
      }
      if ('content' in step || 'usage' in step) continue
      calls.push({ id: step.id ?? this.nextCallId(), name: step.call, args: 'argsText' in step ? step.argsText : JSON.stringify(step.args) })
    }
    calls.forEach((call, index) => {
      res.write(chunk({ tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: call.args } }] }, null))
    })
    res.write(chunk({}, calls.length > 0 ? 'tool_calls' : 'stop'))
    if (steps.some((step) => 'usage' in step)) res.write(usageChunk(countedUsage(messages, steps)))
    res.end('data: [DONE]\n\n')
  }

  /** A whole answer is sent once every `hold` step is released (a summary held while a compaction runs). */
  private async answerWhole(req: IncomingMessage, res: ServerResponse, steps: ScriptStep[]): Promise<void> {
    let closed = false
    req.on('close', () => {
      closed = true
    })
    if (steps.some((s) => 'text' in s && s.hold)) await this.holdUntilReleased(() => closed)
    if (closed) return
    const raw = steps.find((s): s is { content: unknown } => 'content' in s)
    const text = raw ? raw.content : steps.flatMap((s) => ('text' in s ? [s.text] : [])).join('')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        id: 'script',
        object: 'chat.completion',
        created: 1,
        model: 'script',
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    )
  }

  private holdUntilReleased(isClosed: () => boolean): Promise<void> {
    if (isClosed()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const release = () => {
        this.held.delete(release)
        resolve()
      }
      this.held.add(release)
    })
  }

  private nextCallId(): string {
    this.callCount++
    return `call_script_${this.callCount}`
  }
}

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({ id: 'script', object: 'chat.completion.chunk', created: 1, model: 'script', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

/** The usage a `usage` step reports: the prompt's text and the reply's text, each counted at CHARS_PER_TOKEN. */
function countedUsage(messages: EngineMessage[], steps: ScriptStep[]): { prompt_tokens: number; completion_tokens: number; total_tokens: number } {
  const promptChars = messages.reduce((sum, message) => sum + textOf(message.content).length, 0)
  const replyChars = steps.reduce((sum, step) => sum + ('text' in step ? step.text.length : 0), 0)
  const prompt = Math.ceil(promptChars / CHARS_PER_TOKEN)
  const completion = Math.max(1, Math.ceil(replyChars / CHARS_PER_TOKEN))
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return (content as { type?: string; text?: string }[]).map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('')
}

/** The last chunk of a stream that includes usage: no choices, only the usage (OpenAI's `include_usage` form). */
function usageChunk(usage: Record<string, number>): string {
  return `data: ${JSON.stringify({ id: 'script', object: 'chat.completion.chunk', created: 1, model: 'script', choices: [], usage })}\n\n`
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function imagesOf(messages: EngineMessage[]): Buffer[] {
  const images: Buffer[] = []
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    for (const part of message.content as { type?: string; image_url?: { url?: string } }[]) {
      const url = part.type === 'image_url' ? part.image_url?.url : undefined
      const data = url ? /^data:[^;]+;base64,(.*)$/s.exec(url)?.[1] : undefined
      if (data) images.push(Buffer.from(data, 'base64'))
    }
  }
  return images
}

function parseMaybeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return text
    throw error
  }
}
