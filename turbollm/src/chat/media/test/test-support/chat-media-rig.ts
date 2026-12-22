// The rig of the media-generation/chat daemon checks: a real test daemon (the parent's media-daemon.ts boot seam)
// whose chat model is model-script (model-script.ts) behind the parent's stand-in llama-server (gpu-stand-in.ts),
// spawned and stopped by the daemon's real Manager, so the parent's swap unloads and reloads it as a real model. The
// media backend is the parent's in-process test-backend unless a check needs the ComfyUI backend (no address set, a
// silent address, comfy-stub). One event-log subscriber from boot. Everything the rig starts is stopped in `t.after`.
//
// The stand-in's script is replaced by a forwarding one (SCRIPT_ENGINE_SOURCE): it answers /health as the parent's
// does (a held or failing load through control.json) and forwards every chat request to the in-process model-script.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { Config, Engine } from '../../../../config/config'
import { Scanner } from '../../../../models/scanner'
import { writeFileAtomicSync } from '../../../../util/atomic-write'
import type { ContractClient } from '../../../../media/test/test-support/contract-client'
import type { EventLog, ReceivedEvent } from '../../../../media/test/test-support/event-log'
import { eventually } from '../../../../media/test/test-support/gpu-rig'
import { type EngineControl, LOAD_OPTIONS_CTX, modelPorts, StandInEngine } from '../../../../media/test/test-support/gpu-stand-in'
import { bootMediaDaemon, type MediaClock, type MediaDaemon, type TestWorkflow, textToImage } from '../../../../media/test/test-support/media-daemon'
import { IngressCaller } from '../../../../media/test/test-support/store-access'
import { type RenderScript, TestBackend } from '../../../../media/test/test-support/test-backend'
import { ChatTurn } from './chat-turn'
import { ModelScript } from './model-script'

export const ENGINE_ID = 'script-engine'
/** The capabilities a remote browser's credential needs to chat, without and with media generation. */
export const REMOTE_CHAT_GRANT = ['models:use']
export const REMOTE_MEDIA_GRANT = ['models:use', 'media:generate']

/** The stand-in llama-server, forwarding chat requests to model-script (its URL is in control.json `scriptUrl`). */
const SCRIPT_ENGINE_SOURCE = `
const http = require('http')
const fs = require('fs')
const path = require('path')
const dir = __dirname
const args = process.argv.slice(2)
if (!args.includes('-m')) { console.log('version: 1 (stand-in)'); process.exit(0) }
const port = Number(args[args.indexOf('--port') + 1])
const model = path.basename(args[args.indexOf('-m') + 1], '.gguf')
const control = () => {
  const file = path.join(dir, 'control.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
}
fs.appendFileSync(path.join(dir, 'starts.log'), JSON.stringify({ model, args, at: Date.now(), pid: process.pid }) + '\\n')
if ((control().failModels || []).includes(model)) { console.error('error loading model ' + model); process.exit(1) }
const forward = (req, res) => {
  const target = new URL(req.url, control().scriptUrl)
  const upstream = http.request(target, { method: req.method, headers: { 'content-type': 'application/json' } }, (answer) => {
    res.writeHead(answer.statusCode || 500, { 'content-type': answer.headers['content-type'] || 'application/json' })
    answer.pipe(res)
  })
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
  res.on('close', () => upstream.destroy())
  req.pipe(upstream)
}
http.createServer((req, res) => {
  if (req.url === '/health') {
    const held = control().holdLoads === true
    res.writeHead(held ? 503 : 200, { 'content-type': 'application/json' })
    res.end(held ? '{"error":{"message":"Loading model"}}' : '{"status":"ok"}')
    return
  }
  if (req.method === 'POST' && req.url.startsWith('/v1/chat/completions')) return forward(req, res)
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
}).listen(port, '127.0.0.1')
process.on('SIGTERM', () => process.exit(0))
`

export interface ChatMediaRigOptions {
  /** The criterion under test, prefixed to the rig's assertion messages. */
  criterion: string
  /** `test` (default): the parent's in-process test-backend. `comfyui`: the ComfyUI backend at `comfyUrl`. */
  backend?: 'test' | 'comfyui'
  /** The ComfyUI address with the ComfyUI backend; '' is "no address set" (availability `not_configured`). */
  comfyUrl?: string
  /** Whether the backend shares the GPU with the chat model, so a job swaps the model out (default false). */
  sharesGpu?: boolean
  /** Settings > Tool permissions "auto-allow" (`tools.autoAllowAll`, default false). */
  autoAllow?: boolean
  /** Load the chat model at boot (default true). */
  loadModel?: boolean
  workflows?: readonly TestWorkflow[]
  clock?: MediaClock
  configure?: (c: Config) => void
}

/** One message as `GET /api/v1/conversations/:id` returns it, with the fields this feature adds (plan section 5). */
export interface MessageView {
  id: string
  role: 'user' | 'assistant'
  content: string
  variantGroup?: string | null
  isActive?: boolean
  stats?: Record<string, unknown>
  toolCalls?: { id?: string; name?: string; status?: string; result?: unknown; error?: unknown }[]
  timeline?: unknown[]
  skillIds?: string[]
  generationParts?: GenerationPartView[]
  parts?: ReplyPartView[]
  [key: string]: unknown
}

/** A stored generation part (plan section 2, `domain/generation-part.ts`). */
export interface GenerationPartView {
  partId: string
  origin: 'forced' | 'tool'
  toolCallId?: string
  kind: 'owning' | 'reference'
  jobId: string | null
  lastState: string
  requested: Record<string, unknown>
  mediaItems: { id: string; type?: string; width?: number; height?: number; durationS?: number | null }[]
  refusal?: { category: string; reason: string } | null
  source?: Record<string, unknown>
}

/** One part of a message's `parts` view (vector `mgch_reply_parts`, camelCase on the wire). */
export interface ReplyPartView {
  type: 'text' | 'image' | 'video' | 'generation'
  text?: string
  partId?: string
  jobId?: string | null
  state?: string
  mediaId?: string
  width?: number
  height?: number
  durationS?: number
  [key: string]: unknown
}

export interface ConversationView {
  id: string
  title: string
  skillIds?: string[]
  messages: MessageView[]
  runningReplyId?: string | null
  [key: string]: unknown
}

/** Who sends: the owner on loopback (default), or a remote-access credential through the ingress. */
export type Sender = { caller?: IngressCaller }

export class ChatMediaRig {
  readonly log: EventLog
  private readonly abort = new AbortController()
  private stopping: Promise<void> | null = null

  private constructor(
    readonly t: TestContext,
    readonly opts: ChatMediaRigOptions,
    readonly daemon: MediaDaemon,
    readonly engine: StandInEngine,
    readonly backend: TestBackend,
    readonly script: ModelScript,
  ) {
    this.log = daemon.subscribe()
  }

  static async boot(t: TestContext, opts: ChatMediaRigOptions): Promise<ChatMediaRig> {
    const script = await new ModelScript().start()
    const engine = new StandInEngine()
    writeFileAtomicSync(join(engine.dir, 'stand-in-engine.js'), SCRIPT_ENGINE_SOURCE)
    engine.control({ scriptUrl: script.url } as EngineControl)
    mockLibrary(t, engine)
    const ports = await modelPorts(engine.models)
    const backend = new TestBackend()
    backend.sharesGpuWithChat = opts.sharesGpu ?? false
    const useComfy = opts.backend === 'comfyui'
    const daemon = await bootMediaDaemon({
      backends: useComfy ? undefined : { test: backend },
      backend: useComfy ? 'comfyui' : 'test',
      clock: opts.clock,
      workflows: opts.workflows,
      sharesGpu: opts.sharesGpu ?? false,
      comfyui: { enabled: false, url: opts.comfyUrl ?? '' },
      configure: (c) => configureEngine(c, engine, ports, opts),
    })
    const rig = new ChatMediaRig(t, opts, daemon, engine, backend, script)
    t.after(async () => {
      await rig.stop()
      engine.killLeftovers()
      await script.stop()
    })
    await rig.log.opened
    if (opts.loadModel ?? true) await rig.loadModel()
    return rig
  }

  get client(): ContractClient {
    return this.daemon.client
  }

  get origin(): string {
    return this.daemon.origin
  }

  /** The chat model's display name (what `mgen.stage.reloading` names). */
  get modelName(): string {
    return this.engine.models.M.name
  }

  stop(): Promise<void> {
    this.abort.abort()
    this.stopping ??= this.daemon.stop()
    return this.stopping
  }

  /** Loads the chat model M and waits until the engine reports it running. */
  async loadModel(): Promise<void> {
    const res = await this.fetch('/api/v1/engine/start', { method: 'POST', body: { modelKey: this.engine.models.M.key, profileOverrides: { ctx: LOAD_OPTIONS_CTX } } })
    assert.equal(res.status, 202, `${this.opts.criterion}: the load of the chat model answered ${res.status}`)
    await this.waitModelLoaded()
  }

  waitModelLoaded(): Promise<void> {
    return eventually(() => {
      const status = this.daemon.deps.manager.status()
      return status.state === 'running' && status.model?.key === this.engine.models.M.key
    }, `${this.opts.criterion}: the engine reports the chat model loaded`)
  }

  waitModelUnloaded(): Promise<void> {
    return eventually(() => {
      const state = this.daemon.deps.manager.status().state
      return state === 'stopped' || state === 'error'
    }, `${this.opts.criterion}: the engine reports the chat model unloaded`)
  }

  /** The stand-in's control file (a held load: `{holdLoads: true}`; a failing reload: `{failModels: [model]}`). */
  engineControl(control: EngineControl): void {
    this.engine.control({ ...control, scriptUrl: this.script.url } as EngineControl)
  }

  /** The model file name `failModels` names for the chat model. */
  get modelFileName(): string {
    return 'model-m'
  }

  /** A remote-access credential through the ingress with `capabilities`. Closed when the test ends. */
  remote(capabilities: string[]): IngressCaller {
    const caller = IngressCaller.open(this.daemon, capabilities)
    this.t.after(() => caller.close())
    return caller
  }

  /** `POST /api/v1/conversations` with `fields` (title, allowedTools, ...); returns the new chat's ID. */
  async conversation(fields: Record<string, unknown> = {}): Promise<string> {
    const res = await this.json<{ id: string }>('POST', '/api/v1/conversations', { title: 'mgch chat', ...fields })
    assert.equal(res.status, 201, `${this.opts.criterion}: creating a chat answered ${res.status} ${JSON.stringify(res.body)}`)
    return res.body.id
  }

  /** `chat_send`: `POST /api/v1/conversations/:id/messages` with `body` (`content`, `output`, fields, `requestKey`). */
  send(convId: string, body: Record<string, unknown>, sender: Sender = {}): ChatTurn {
    return this.turn('POST', `/api/v1/conversations/${encodeURIComponent(convId)}/messages`, body, sender)
  }

  /** `POST /api/v1/conversations/:id/continue` (Regenerate `{regenerate, messageId}`, edit and resend `{edit}`). */
  continueTurn(convId: string, body: Record<string, unknown>, sender: Sender = {}): ChatTurn {
    return this.turn('POST', `/api/v1/conversations/${encodeURIComponent(convId)}/continue`, body, sender)
  }

  /** Follow or reattach to a chat's turn stream (`GET .../stream?run=&fromSeq=`). */
  follow(convId: string, query: { run?: string; fromSeq?: number } = {}, sender: Sender = {}): ChatTurn {
    const search = new URLSearchParams()
    if (query.run !== undefined) search.set('run', query.run)
    if (query.fromSeq !== undefined) search.set('fromSeq', String(query.fromSeq))
    const path = `/api/v1/conversations/${encodeURIComponent(convId)}/stream${search.size ? `?${search}` : ''}`
    if (sender.caller) return new ChatTurn(sender.caller.response('GET', path, { headers: { accept: 'text/event-stream' }, signal: this.abort.signal }))
    return ChatTurn.get(this.origin, path, { signal: this.abort.signal })
  }

  /** `conversation_read`. */
  async read(convId: string, sender: Sender = {}): Promise<ConversationView> {
    const res = await this.json<ConversationView>('GET', `/api/v1/conversations/${encodeURIComponent(convId)}`, undefined, sender)
    assert.equal(res.status, 200, `${this.opts.criterion}: reading chat ${convId} answered ${res.status}`)
    return res.body
  }

  /** The chat's messages of `role` in shown order. */
  async messages(convId: string, role?: 'user' | 'assistant'): Promise<MessageView[]> {
    const { messages } = await this.read(convId)
    return role ? messages.filter((m) => m.role === role) : messages
  }

  /** Stop (`POST /api/v1/chat/stop`). */
  stopTurn(convId: string, messageId?: string): Promise<JsonAnswer> {
    return this.json('POST', '/api/v1/chat/stop', { conversationId: convId, ...(messageId ? { messageId } : {}) })
  }

  /** Answer a pending tool approval of `toolName`: `allow`, `deny`, `allow_chat` or `always_allow` (the existing decisions). */
  approve(convId: string, toolCallId: string, toolName: string, decision: 'allow' | 'deny' | 'allow_chat' | 'always_allow'): Promise<JsonAnswer> {
    return this.json('POST', `/api/v1/conversations/${encodeURIComponent(convId)}/tool-calls/${encodeURIComponent(toolCallId)}/approve`, { toolName, decision })
  }

  fork(convId: string, messageId: string): Promise<JsonAnswer> {
    return this.json('POST', `/api/v1/conversations/${encodeURIComponent(convId)}/fork`, { messageId })
  }

  deleteConversation(convId: string): Promise<JsonAnswer> {
    return this.json('DELETE', `/api/v1/conversations/${encodeURIComponent(convId)}`)
  }

  deleteMessage(convId: string, messageId: string): Promise<JsonAnswer> {
    return this.json('DELETE', `/api/v1/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}`)
  }

  activate(convId: string, messageId: string): Promise<JsonAnswer> {
    return this.json('POST', `/api/v1/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}/activate`, {})
  }

  patchConversation(convId: string, patch: Record<string, unknown>): Promise<JsonAnswer> {
    return this.json('PATCH', `/api/v1/conversations/${encodeURIComponent(convId)}`, patch)
  }

  patchSettings(patch: Record<string, unknown>): Promise<JsonAnswer> {
    return this.json('PATCH', '/api/v1/settings', patch)
  }

  /** Card Retry (new route, plan section 5). */
  retryPart(convId: string, messageId: string, partId: string, sender: Sender = {}): Promise<JsonAnswer> {
    return this.json('POST', `/api/v1/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}/parts/${encodeURIComponent(partId)}/retry`, {}, sender)
  }

  /** Result Details (new route, plan section 5). */
  partDetails(convId: string, messageId: string, partId: string): Promise<JsonAnswer> {
    return this.json('GET', `/api/v1/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}/parts/${encodeURIComponent(partId)}/details`)
  }

  /** Submits one job straight to the parent (a job "from another chat" that fills the queue), scripted by `script`. */
  async submitJob(prompt: string, script: Partial<RenderScript> = {}): Promise<string> {
    this.backend.next(script)
    const answer = await this.client.submit(textToImage(prompt, { request_key: `rig-${prompt}-${Date.now()}` }))
    assert.ok(answer.failure === null && typeof answer.body.id === 'string', `${this.opts.criterion}: submit answered ${answer.status} ${JSON.stringify(answer.body)}`)
    return answer.body.id
  }

  /** Resolves once the backend has accepted `count` jobs in total. */
  async waitForAccepted(count: number, deadlineMs = 30_000): Promise<void> {
    await eventually(() => this.backend.accepted.length >= count, `${this.opts.criterion}: ${count} jobs accepted by the backend`, deadlineMs)
  }

  /** The job's end event on the daemon event channel. */
  ended(jobId: string, deadlineMs = 30_000): Promise<ReceivedEvent> {
    return this.log.waitForEnd(jobId, deadlineMs)
  }

  /** The first `mgen.job` event of `jobId` that `match` accepts. */
  jobEvent(jobId: string, match: (data: Record<string, unknown>) => boolean, what: string, deadlineMs = 30_000): Promise<ReceivedEvent> {
    return this.log.waitFor((e) => e.event === 'mgen.job' && e.data.id === jobId && match(e.data), `${jobId} ${what}`, deadlineMs)
  }

  /** IDs of every job the parent's queue snapshot lists. */
  async jobIds(): Promise<string[]> {
    const queue = await this.client.queue()
    return queue.body.jobs.map((j) => j.id)
  }

  /** A JSON request to the daemon as the owner, or as `sender.caller`. */
  async json<T = Record<string, unknown>>(method: string, path: string, body?: unknown, sender: Sender = {}): Promise<{ status: number; body: T }> {
    const res = sender.caller
      ? await sender.caller.response(method, path, body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
      : await this.fetch(path, { method, body })
    const text = await res.text()
    return { status: res.status, body: (text ? safeJson(text) : {}) as T }
  }

  private turn(method: string, path: string, body: Record<string, unknown>, sender: Sender): ChatTurn {
    if (sender.caller) {
      return new ChatTurn(
        sender.caller.response(method, path, {
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
          signal: this.abort.signal,
        }),
      )
    }
    return ChatTurn.post(this.origin, path, body, { signal: this.abort.signal })
  }

  private fetch(path: string, init: { method?: string; body?: unknown }): Promise<Response> {
    return fetch(`${this.origin}${path}`, {
      method: init.method ?? 'GET',
      headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: this.abort.signal,
    })
  }
}

export type JsonAnswer = { status: number; body: Record<string, unknown> }

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return { raw: text.slice(0, 400) }
    throw error
  }
}

function configureEngine(c: Config, engine: StandInEngine, ports: Record<string, number>, opts: ChatMediaRigOptions): void {
  const standIn: Engine = { id: ENGINE_ID, name: ENGINE_ID, binPath: engine.bin, kind: 'llama-server', version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '' } as Engine
  c.engines = [standIn]
  c.activeEngineId = ENGINE_ID
  c.gateway.autoSwap = true
  c.gateway.keepN = 1
  c.autoLoadOnStart = false
  c.comfyui.reverseGate = false
  c.daemon.autoGenerateTitles = false
  c.tools.autoAllowAll = opts.autoAllow ?? false
  for (const model of Object.values(engine.models)) {
    c.modelProfiles[model.key] = { [ENGINE_ID]: { profile: { port: ports[model.key] }, updatedAt: '' } } as Config['modelProfiles'][string]
  }
  opts.configure?.(c)
}

/** The model library holds exactly the stand-in's fixture models; no file is scanned. */
function mockLibrary(t: TestContext, engine: StandInEngine): void {
  const models = Object.values(engine.models)
  t.mock.method(Scanner.prototype, 'list', () => ({ models, scanning: false, lastScanAt: '' }))
  t.mock.method(Scanner.prototype, 'get', (key: string) => models.find((m) => m.key === key))
  t.mock.method(Scanner.prototype, 'rescan', () => Promise.resolve())
}
