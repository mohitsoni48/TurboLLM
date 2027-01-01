// The chat routes of the daemon (registerChatRoutes, the real send, continue, compact and conversation routes over a
// real ConversationStore) on a `Deps` double whose loaded engine is the engine-kind stub (engine-kind-stub.ts) of a
// chosen kind and context window, as chat-routes.litert-lm-sampling.test.ts runs LiteRT-LM (seam plan
// docs/dexter/chat-engine-fixes-web-typescript-plan.md, section 0.3, "Engine stub needed"). The engine is a real
// loopback server reached through the daemon's own upstream call; a linked host is a second stub reached through the
// Turbo Link proxy. Settings Max response tokens and the engine kind can change between turns. The test's clock moves
// only when a stub request ends (`durationMs`), through node:test's Date mock. The developer request log is the
// daemon's own RequestLog, read through the real `GET /api/v1/requests` route, and is off unless a test turns it on
// (`requestLog`, Settings `requestLog.enabled`), so earlier tests keep the request path they were written against.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import type { TestContext } from 'node:test'
import { Hono } from 'hono'
import type { Deps } from '../../../deps'
import { chatRegistries } from '../../../test-support/chat-registries'
import { tmpDir } from '../../../test-support/tmp'
import { registerDiagnosticsRoutes } from '../../../api/diagnostics-routes'
import { RequestLog, type RequestLogEntry } from '../../../observability/request-log'
import { registerChatRoutes } from '../../chat-routes'
import { ConversationStore } from '../../db'
import { EngineKindStub } from './engine-kind-stub'

export const LINKED_MODEL = 'host-machine/qwen3-host'
const LINKED_MODEL_KEY = 'qwen3-host'
const LOCAL_MODEL = { key: 'qwen3-1.7b-mlx', name: 'Qwen3 1.7B 4bit MLX' }
/** The extra pass's final-answer prompt (generation-core.ts), which only the extra pass's request holds. */
export const EXTRA_PASS_PROMPT = 'Please now write your final answer based on what you found.'

export interface EngineKindDaemonOptions {
  kind: string
  contextWindow: number
  /** Settings Max response tokens (`modelDefaults.maxTokens`); 0 is unlimited. */
  settingsMax?: number
  /** The stub's reply length when a request names none (mlx-lm: 512). */
  defaultCap?: number
  /** Settings > Tool permissions auto-allow (default true, so a web_search round runs without asking). */
  autoAllow?: boolean
  /** Settings > auto-generate titles for a chat still called "New chat" (default false). */
  autoTitles?: boolean
  /** Settings > developer request log (`requestLog.enabled`; default false here, true in the app). */
  requestLog?: boolean
}

/** One turn stream frame. */
export interface Frame {
  event: string
  data: Record<string, unknown>
}

/** A turn read to its end. */
export interface FinishedTurn {
  status: number
  frames: Frame[]
  /** The `done` frame's message (the finalised reply), if the turn sent one. */
  doneMessage: Record<string, unknown> | undefined
  errors: Frame[]
}

export interface StoredMessage {
  id: string
  role: string
  content: string
  reasoning?: string
  stats: Record<string, unknown>
  toolCalls?: unknown[]
  [key: string]: unknown
}

export class EngineKindDaemon {
  readonly app = new Hono()
  readonly store: ConversationStore
  readonly requestLog = new RequestLog()
  /** How many times the daemon ran a tool for a turn. */
  toolRuns = 0
  private kind: string
  private contextWindow: number
  private readonly settings: { modelDefaults: { maxTokens: number }; requestLog: { enabled: boolean; captureBodies: boolean; maxEntries: number } } & Record<string, unknown>

  private constructor(
    readonly engine: EngineKindStub,
    readonly host: EngineKindStub,
    dir: string,
    options: EngineKindDaemonOptions,
  ) {
    this.kind = options.kind
    this.contextWindow = options.contextWindow
    this.store = new ConversationStore(dir)
    this.settings = {
      modelDefaults: { maxTokens: options.settingsMax ?? 0 },
      gateway: { autoSwap: true },
      daemon: { autoGenerateTitles: options.autoTitles ?? false, experimental: { memory: false }, autoMemoryEnabled: false },
      tools: { toolPolicies: {}, autoAllowAll: options.autoAllow ?? true },
      requestLog: { enabled: options.requestLog ?? false, captureBodies: false, maxEntries: 500 },
    }
    const deps = this.deps(dir)
    registerChatRoutes(this.app, deps)
    registerDiagnosticsRoutes(this.app, deps)
  }

  static async boot(t: TestContext, options: EngineKindDaemonOptions): Promise<EngineKindDaemon> {
    // The directory first, on the real clock: the process's scratch root is named by its creation time, and a root
    // named by the mocked clock reads as abandoned to the other test processes, which sweep it away.
    const dir = tmpDir('tllm-chef-engine-kind-')
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-24T10:00:00Z') })
    const onDuration = (ms: number) => t.mock.timers.tick(ms)
    const engine = await new EngineKindStub({ defaultCap: options.defaultCap ?? 512, onDuration }).start()
    const host = await new EngineKindStub({ defaultCap: options.defaultCap ?? 512, onDuration }).start()
    const daemon = new EngineKindDaemon(engine, host, dir, options)
    t.after(async () => {
      await engine.stop()
      await host.stop()
      daemon.store.close()
      rmSync(dir, { recursive: true, force: true })
    })
    return daemon
  }

  /** The engine kind the loaded model now runs on (a model reloaded on another engine). */
  setKind(kind: string): void {
    this.kind = kind
  }

  setContextWindow(tokens: number): void {
    this.contextWindow = tokens
  }

  /** Settings > developer request log on or off. */
  setRequestLog(enabled: boolean): void {
    this.settings.requestLog.enabled = enabled
  }

  /** `GET /api/v1/requests`: the request log's entries, oldest first. */
  async requestLogEntries(): Promise<RequestLogEntry[]> {
    const res = await this.app.request('/api/v1/requests')
    assert.equal(res.status, 200, `reading the request log answered ${res.status}`)
    return ((await res.json()) as { entries: RequestLogEntry[] }).entries
  }

  /** Settings Max response tokens. */
  setSettingsMax(tokens: number): void {
    this.settings.modelDefaults.maxTokens = tokens
  }

  /** A new chat; `sampling` is the chat's own (`max_tokens` is the chat's max tokens), `toolPolicy` its persona's,
   *  `preserveThinking` its preserve-thinking setting (unset: a new chat's default, on). */
  conversation(fields: { sampling?: Record<string, unknown>; toolPolicy?: string; title?: string; preserveThinking?: boolean } = {}): string {
    const conv = this.store.createConversation({
      title: fields.title ?? 'chef chat',
      ...(fields.sampling ? { sampling: fields.sampling } : {}),
      ...(fields.toolPolicy ? { toolPolicy: fields.toolPolicy } : {}),
      ...(fields.preserveThinking !== undefined ? { preserveThinking: fields.preserveThinking } : {}),
    })
    return conv.id
  }

  /** `PATCH /api/v1/conversations/:id` with `sampling` (the chat's max tokens is `sampling.max_tokens`). */
  async setSampling(convId: string, sampling: Record<string, unknown>): Promise<void> {
    const res = await this.app.request(`/api/v1/conversations/${convId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sampling }) })
    assert.equal(res.status, 200, `PATCH sampling answered ${res.status} ${await res.text()}`)
  }

  /** `POST /api/v1/conversations/:id/messages`, read to the turn's end. */
  send(convId: string, content: string, extra: Record<string, unknown> = {}): Promise<FinishedTurn> {
    return this.turn(`/api/v1/conversations/${convId}/messages`, { content, ...extra })
  }

  /** A send read as its frames arrive, for a turn the test stops or holds. */
  async startSend(convId: string, content: string): Promise<RunningTurn> {
    const res = await this.app.request(`/api/v1/conversations/${convId}/messages`, post({ content }))
    return new RunningTurn(res)
  }

  /** `POST .../continue` with no body: Continue the last reply. */
  continueReply(convId: string): Promise<FinishedTurn> {
    return this.turn(`/api/v1/conversations/${convId}/continue`, {})
  }

  /** `POST .../continue` with `{regenerate: true, messageId}`: Regenerate the last reply. */
  regenerate(convId: string, messageId: string): Promise<FinishedTurn> {
    return this.turn(`/api/v1/conversations/${convId}/continue`, { regenerate: true, messageId })
  }

  /** `POST .../continue` with `{edit: {messageId, content}}`: Save & Resend of a question. */
  editAndResend(convId: string, messageId: string, content: string): Promise<FinishedTurn> {
    return this.turn(`/api/v1/conversations/${convId}/continue`, { edit: { messageId, content } })
  }

  /** `POST .../compact`. */
  async compact(convId: string): Promise<number> {
    const res = await this.app.request(`/api/v1/conversations/${convId}/compact`, post({}))
    await res.text()
    return res.status
  }

  /** `POST /api/v1/chat/stop`; resolves with Stop's answer and when it came (performance.now()). */
  async stop(convId: string): Promise<{ stopped: boolean; answeredAt: number }> {
    const res = await this.app.request('/api/v1/chat/stop', post({ conversationId: convId }))
    const answer = (await res.json()) as { stopped?: boolean }
    return { stopped: answer.stopped === true, answeredAt: performance.now() }
  }

  /** `GET /api/v1/conversations/:id`'s messages. */
  async messages(convId: string): Promise<StoredMessage[]> {
    const res = await this.app.request(`/api/v1/conversations/${convId}`)
    assert.equal(res.status, 200, `reading chat ${convId} answered ${res.status}`)
    return ((await res.json()) as { messages: StoredMessage[] }).messages
  }

  async lastReply(convId: string): Promise<StoredMessage> {
    const reply = (await this.messages(convId)).filter((m) => m.role === 'assistant').at(-1)
    assert.ok(reply, `chat ${convId} holds a reply`)
    return reply
  }

  private async turn(path: string, body: Record<string, unknown>): Promise<FinishedTurn> {
    const res = await this.app.request(path, post(body))
    return readTurn(res)
  }

  private deps(dir: string): Deps {
    const settings = this.settings
    const engine = () => ({ kind: this.kind, id: `engine-${this.kind}`, capabilities: {} })
    const host = this.host
    return {
      ...chatRegistries(),
      db: this.store,
      store: { snapshot: () => settings, read: () => settings, update: (fn: (c: never) => void) => fn(settings as never), dir: () => dir },
      scanner: { list: () => ({ models: [], scanning: false, lastScanAt: '' }), get: () => undefined },
      registry: { active: engine },
      requestLog: this.requestLog,
      manager: {
        status: () => ({ state: 'running', model: { key: LOCAL_MODEL.key, name: LOCAL_MODEL.name, ctx: this.contextWindow } }),
        sessionStats: () => ({ activeRequests: 0 }),
        target: () => this.engine.url,
        currentOpts: () => ({ engine: engine(), modelPath: `/models/${LOCAL_MODEL.key}` }),
        generationStart: () => {},
        generationEnd: () => {},
        setLiveGen: () => {},
        recordCompletion: () => {},
      },
      modelRouter: {
        resolveRemoteTarget: (id: string) =>
          id === LINKED_MODEL ? { remote: { linkId: 'link-1', baseUrl: host.url, token: 'link-token', modelKey: LINKED_MODEL_KEY } } : undefined,
        poolEngineIds: () => new Set<string>(),
      },
      remoteCatalog: { modelOn: () => ({ name: 'Qwen3 on the host', nativeCtx: this.contextWindow }) },
      tools: {
        buildToolDefinitions: async () => [WEB_SEARCH_DEFINITION],
        executeTool: async () => {
          this.toolRuns++
          return 'Result 1: foxes are small canids.'
        },
      },
    } as unknown as Deps
  }
}

const WEB_SEARCH_DEFINITION = {
  type: 'function',
  function: {
    name: 'web_search',
    description: 'Search the web.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
}

function post(body: Record<string, unknown>): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

/** Reads a turn's event stream to its end. */
export async function readTurn(res: Response): Promise<FinishedTurn> {
  const text = await res.text()
  const frames = text
    .split('\n\n')
    .filter((block) => block.startsWith('event: '))
    .map((block) => ({
      event: /^event: (.*)$/m.exec(block)?.[1] ?? '',
      data: JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}') as Record<string, unknown>,
    }))
  const done = frames.find((f) => f.event === 'done')
  return {
    status: res.status,
    frames,
    doneMessage: done?.data.message as Record<string, unknown> | undefined,
    errors: frames.filter((f) => f.event === 'error'),
  }
}

/** A turn stream read frame by frame while it runs. */
export class RunningTurn {
  readonly frames: Frame[] = []
  readonly finished: Promise<FinishedTurn>
  private readonly listeners = new Set<() => void>()

  constructor(res: Response) {
    this.finished = this.read(res)
  }

  /** Resolves with the first frame `match` accepts, or fails at the deadline (read on the real clock). */
  waitFor(match: (frame: Frame) => boolean, what: string, deadlineMs = 10_000): Promise<Frame> {
    const found = this.frames.find(match)
    if (found) return Promise.resolve(found)
    return new Promise<Frame>((resolve, reject) => {
      const check = () => {
        const frame = this.frames.find(match)
        if (!frame) return
        cleanup()
        resolve(frame)
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error(`the turn stream sent no ${what} within ${deadlineMs} ms`))
      }, deadlineMs)
      const cleanup = () => {
        clearTimeout(timer)
        this.listeners.delete(check)
      }
      this.listeners.add(check)
    })
  }

  private async read(res: Response): Promise<FinishedTurn> {
    const reader = res.body?.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop() ?? ''
      for (const block of blocks) this.take(block)
    }
    this.take(buffer)
    const done = this.frames.find((f) => f.event === 'done')
    return { status: res.status, frames: this.frames, doneMessage: done?.data.message as Record<string, unknown> | undefined, errors: this.frames.filter((f) => f.event === 'error') }
  }

  private take(block: string): void {
    if (!block.startsWith('event: ')) return
    this.frames.push({ event: /^event: (.*)$/m.exec(block)?.[1] ?? '', data: JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}') as Record<string, unknown> })
    for (const listener of [...this.listeners]) listener()
  }
}
