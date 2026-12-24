// The harness's comfy-stub (checks.md, Harness): a ComfyUI protocol stub on a free loopback port. It serves the
// prompt, upload, view, interrupt, queue delete, history and system-stats endpoints and the event socket (progress,
// executing, executed, binary preview frames, execution error), and records every request with its arrival time.
// Each test scripts its renders; a render can be held before a step until the test releases it. It can be stopped,
// restarted on the same port and made silent (accepts no connection).
//
// Deleting an uploaded input (MGEN-C-082, MGEN-C-106 "where ComfyUI's API permits") has no ComfyUI core endpoint;
// the stub serves it as the TurboLLM gate node's route `POST /turbollm/input/delete {filename, subfolder}`.
//
// The node definition listing (`GET /object_info`) is opt-in (`serveListing`), as media-generation/workflows' plan
// section 6 asks: a stub that was not given one answers 404 there, so the parent's flows keep a ComfyUI with no
// usable listing. With one, each loader input's options are the files present in the install's
// `models/<folder kind>/` at the moment of each request (workflows checks.md, Harness: comfy-stub listing).
import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pipeline } from 'node:stream/promises'
import { createRequire } from 'node:module'
import type { Duplex } from 'node:stream'
import { fixtureBytes } from './vectors'

/** The part of the `ws` package (untyped in this project) the stub uses. */
interface WebSocket {
  send(data: string | Buffer): void
  terminate(): void
  on(event: 'close', listener: () => void): void
}
interface WebSocketServer {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, done: (ws: WebSocket) => void): void
  close(): void
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { noServer: true }) => WebSocketServer
}

export interface StubOutput {
  filename: string
  declaredType: string
  /** Bytes served by /view, or a file streamed from disk (the size-limit files). */
  bytes?: Uint8Array
  path?: string
}

export interface StubScript {
  stepsPerPass: number
  passes: number
  previews: number
  outputs: StubOutput[]
  /** An execution error message instead of outputs. */
  error: string | null
  /** Hold before step n (0 = before any step) until `release`. */
  holdBeforeStep: number | null
  /** Milliseconds between steps (real time; 0 = as fast as the socket allows). */
  stepDelayMs: number
  /** Runs the prompt's graph as ComfyUI does: `execution_cached` (nothing cached), then an `executing` message for
   *  every node in dependency order, with `stepsPerPass` sampling steps on each sampler node, and `executed` on each
   *  output node. Off: the stub's short form, one `executing` per sampling pass. */
  executesEveryNode: boolean
}

export function defaultStubScript(): StubScript {
  return {
    stepsPerPass: 4,
    passes: 1,
    previews: 1,
    outputs: [{ filename: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes('output-with-metadata.png') }],
    error: null,
    holdBeforeStep: null,
    stepDelayMs: 0,
    executesEveryNode: false,
  }
}

/** A node definition listing in ComfyUI's `/object_info` format. */
export type NodeListing = Record<string, { input: { required?: Record<string, unknown[]>; optional?: Record<string, unknown[]> }; [k: string]: unknown }>

/** The model folder kind each built-in loader input lists (workflows tools/reference/mgwf_graph.py LOADER_FOLDERS). */
export const LOADER_FOLDERS: Record<string, Record<string, string>> = {
  CheckpointLoaderSimple: { ckpt_name: 'checkpoints' },
  LoraLoader: { lora_name: 'loras' },
  UNETLoader: { unet_name: 'diffusion_models' },
  CLIPLoader: { clip_name: 'text_encoders' },
  VAELoader: { vae_name: 'vae' },
  CLIPVisionLoader: { clip_name: 'clip_vision' },
}

/** A refusal of `POST /prompt` as ComfyUI sends it for a graph that fails its validation. */
export interface PromptRefusal {
  status: number
  body: Record<string, unknown>
}

export interface RecordedRequest {
  method: string
  path: string
  at: number
  body: unknown
}

interface Prompt {
  id: string
  clientId: string
  graph: Record<string, unknown>
  extraData: Record<string, unknown>
  script: StubScript
  step: number
  releaseTo: number
  interrupted: boolean
  deleted: boolean
  wake: (() => void) | null
  done: boolean
}

export class ComfyStub {
  readonly requests: RecordedRequest[] = []
  readonly prompts: Prompt[] = []
  /** ComfyUI's input folder: uploaded name to bytes. */
  readonly inputFiles = new Map<string, Uint8Array>()
  private readonly scripts: Partial<StubScript>[] = []
  private readonly sockets = new Map<string, Set<WebSocket>>()
  private readonly outputsByName = new Map<string, StubOutput>()
  private server: Server | null = null
  private wss: WebSocketServer | null = null
  private queueTail: Promise<void> = Promise.resolve()
  private listing: { definitions: NodeListing; installDir: string } | null = null
  private readonly removedNodeTypes = new Set<string>()
  private readonly promptRefusals: PromptRefusal[] = []
  port = 0

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  /** Starts listening (on `port` when given, so a restart keeps the address). */
  async start(port = this.port): Promise<this> {
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        res.statusCode = 500
        res.end(String(error))
      })
    })
    const wss = new WebSocketServer({ noServer: true })
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://stub')
      this.record(req.method ?? 'GET', url.pathname, null)
      wss.handleUpgrade(req, socket, head, (ws) => this.addSocket(url.searchParams.get('clientId') ?? '', ws))
    })
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
    this.port = (server.address() as AddressInfo).port
    this.server = server
    this.wss = wss
    return this
  }

  /** Stops answering: every socket closes and nothing listens on the port. */
  async stop(): Promise<void> {
    for (const set of this.sockets.values()) for (const ws of set) ws.terminate()
    this.sockets.clear()
    this.wss?.close()
    const server = this.server
    this.server = null
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  /** Scripts the next prompt (scripts queue up in arrival order). */
  next(script: Partial<StubScript>): this {
    this.scripts.push(script)
    return this
  }

  /** Serves `GET /object_info` from `definitions`, each loader's options read from `<installDir>/models/<kind>/`. */
  serveListing(definitions: NodeListing, installDir: string): this {
    this.listing = { definitions, installDir }
    return this
  }

  /** Leaves these node types out of every listing from now on (`comfy: {remove_node_types}`). */
  removeNodeTypes(types: readonly string[]): this {
    for (const type of types) this.removedNodeTypes.add(type)
    return this
  }

  restoreNodeTypes(): this {
    this.removedNodeTypes.clear()
    return this
  }

  /** Answers the next `POST /prompt` with this refusal instead of queueing it. */
  refuseNextPrompt(refusal: PromptRefusal): this {
    this.promptRefusals.push(refusal)
    return this
  }

  /** Lets a held render go on up to (not including) step `toStep`; Infinity runs it to the end. */
  release(promptId: string, toStep = Number.POSITIVE_INFINITY): void {
    const prompt = this.prompts.find((p) => p.id === promptId)
    if (!prompt) throw new Error(`comfy-stub: no prompt ${promptId}`)
    prompt.releaseTo = toStep
    prompt.wake?.()
  }

  /** Requests to one endpoint path. */
  requestsTo(path: string): RecordedRequest[] {
    return this.requests.filter((r) => r.path === path)
  }

  /** Resolves once `count` prompts have arrived. */
  async waitForPrompts(count: number, deadlineMs = 15_000): Promise<Prompt[]> {
    const started = Date.now()
    while (this.prompts.length < count) {
      if (Date.now() - started > deadlineMs) throw new Error(`comfy-stub: ${this.prompts.length} of ${count} prompts arrived`)
      await new Promise((resolve) => setImmediate(resolve))
    }
    return this.prompts
  }

  private record(method: string, path: string, body: unknown): void {
    this.requests.push({ method, path, at: Date.now(), body })
  }

  private addSocket(clientId: string, ws: WebSocket): void {
    const set = this.sockets.get(clientId) ?? new Set<WebSocket>()
    set.add(ws)
    this.sockets.set(clientId, set)
    ws.on('close', () => set.delete(ws))
    ws.send(JSON.stringify({ type: 'status', data: { status: { exec_info: { queue_remaining: 0 } }, sid: clientId } }))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://stub')
    const raw = await readBody(req)
    const isJson = (req.headers['content-type'] ?? '').includes('application/json')
    const body = isJson && raw.length > 0 ? JSON.parse(raw.toString('utf8')) : raw.length > 0 ? `<${raw.length} bytes>` : null
    this.record(req.method ?? 'GET', url.pathname, body)
    const route = `${req.method} ${url.pathname}`
    if (route === 'GET /system_stats') return json(res, { system: { os: 'stub', comfyui_version: 'stub' }, devices: [] })
    if (route === 'GET /object_info' && this.listing) return json(res, this.currentListing(this.listing))
    if (route === 'POST /prompt') {
      const refusal = this.promptRefusals.shift()
      if (refusal) {
        res.statusCode = refusal.status
        return json(res, refusal.body)
      }
      return json(res, this.acceptPrompt(body as Record<string, unknown>))
    }
    if (route === 'POST /upload/image') return json(res, this.upload(raw, String(req.headers['content-type'] ?? '')))
    if (route === 'POST /interrupt') return json(res, this.interrupt())
    if (route === 'POST /queue') return json(res, this.deleteQueued(body as { delete?: string[] }))
    if (route === 'GET /queue') return json(res, this.queueState())
    if (route === 'POST /free') return json(res, {})
    if (route === 'POST /turbollm/input/delete') return json(res, this.deleteInput(body as { filename?: string }))
    if (req.method === 'GET' && url.pathname.startsWith('/history/')) return json(res, this.history(url.pathname.slice(9)))
    if (route === 'GET /view') return this.view(url, res)
    res.statusCode = 404
    res.end('not found')
  }

  private currentListing(listing: { definitions: NodeListing; installDir: string }): NodeListing {
    const served: NodeListing = {}
    for (const [type, definition] of Object.entries(listing.definitions)) {
      if (this.removedNodeTypes.has(type)) continue
      const copy = structuredClone(definition)
      for (const [input, folder] of Object.entries(LOADER_FOLDERS[type] ?? {})) {
        const spec = copy.input.required?.[input]
        if (spec) spec[0] = filesIn(join(listing.installDir, 'models', folder))
      }
      served[type] = copy
    }
    return served
  }

  private acceptPrompt(body: Record<string, unknown>): Record<string, unknown> {
    const script = { ...defaultStubScript(), ...(this.scripts.shift() ?? {}) }
    const prompt: Prompt = {
      id: randomUUID(),
      clientId: String(body.client_id ?? ''),
      graph: (body.prompt ?? {}) as Record<string, unknown>,
      extraData: (body.extra_data ?? {}) as Record<string, unknown>,
      script,
      step: 0,
      releaseTo: script.holdBeforeStep ?? Number.POSITIVE_INFINITY,
      interrupted: false,
      deleted: false,
      wake: null,
      done: false,
    }
    this.prompts.push(prompt)
    this.queueTail = this.queueTail.then(() => this.run(prompt))
    return { prompt_id: prompt.id, number: this.prompts.length, node_errors: {} }
  }

  private async run(prompt: Prompt): Promise<void> {
    if (prompt.deleted) return
    if (prompt.script.executesEveryNode) return this.runEveryNode(prompt)
    const { script } = prompt
    this.send(prompt, { type: 'execution_start', data: { prompt_id: prompt.id } })
    for (let pass = 0; pass < script.passes; pass++) {
      const node = String(3 + pass)
      this.send(prompt, { type: 'executing', data: { node, prompt_id: prompt.id } })
      for (let step = 1; step <= script.stepsPerPass; step++) {
        await this.untilReleased(prompt)
        if (prompt.interrupted) return this.endInterrupted(prompt)
        prompt.step++
        this.send(prompt, { type: 'progress', data: { value: step, max: script.stepsPerPass, prompt_id: prompt.id, node } })
        if (step <= script.previews) this.sendPreview(prompt)
        if (script.stepDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, script.stepDelayMs))
      }
    }
    await this.untilReleased(prompt)
    if (prompt.interrupted) return this.endInterrupted(prompt)
    if (script.error !== null) {
      this.send(prompt, { type: 'execution_error', data: { prompt_id: prompt.id, node_id: '3', exception_message: script.error, exception_type: 'RuntimeError' } })
      prompt.done = true
      return
    }
    const images = script.outputs.map((output) => {
      this.outputsByName.set(output.filename, output)
      return { filename: output.filename, subfolder: '', type: 'output' }
    })
    this.send(prompt, { type: 'executed', data: { node: '9', output: { images }, prompt_id: prompt.id } })
    this.send(prompt, { type: 'executing', data: { node: null, prompt_id: prompt.id } })
    this.send(prompt, { type: 'execution_success', data: { prompt_id: prompt.id } })
    prompt.done = true
  }

  /** The message sequence ComfyUI sends for a graph it runs from scratch (`executesEveryNode`). */
  private async runEveryNode(prompt: Prompt): Promise<void> {
    const { script } = prompt
    this.send(prompt, { type: 'execution_start', data: { prompt_id: prompt.id } })
    this.send(prompt, { type: 'execution_cached', data: { nodes: [], prompt_id: prompt.id } })
    for (const node of executionOrder(prompt.graph)) {
      this.send(prompt, { type: 'executing', data: { node, prompt_id: prompt.id } })
      const classType = String((prompt.graph[node] as { class_type?: unknown } | undefined)?.class_type ?? '')
      if (classType.includes('Sampler')) {
        for (let step = 1; step <= script.stepsPerPass; step++) {
          await this.untilReleased(prompt)
          if (prompt.interrupted) return this.endInterrupted(prompt)
          prompt.step++
          this.send(prompt, { type: 'progress', data: { value: step, max: script.stepsPerPass, prompt_id: prompt.id, node } })
          if (step <= script.previews) this.sendPreview(prompt)
        }
      }
      if (OUTPUT_NODE_TYPES.has(classType)) {
        const files = script.outputs.map((output) => {
          this.outputsByName.set(output.filename, output)
          return { filename: output.filename, subfolder: '', type: 'output' }
        })
        this.send(prompt, { type: 'executed', data: { node, output: { images: files }, prompt_id: prompt.id } })
      }
    }
    await this.untilReleased(prompt)
    if (prompt.interrupted) return this.endInterrupted(prompt)
    this.send(prompt, { type: 'executing', data: { node: null, prompt_id: prompt.id } })
    this.send(prompt, { type: 'execution_success', data: { prompt_id: prompt.id } })
    prompt.done = true
  }

  private endInterrupted(prompt: Prompt): void {
    this.send(prompt, { type: 'execution_interrupted', data: { prompt_id: prompt.id } })
    prompt.done = true
  }

  private untilReleased(prompt: Prompt): Promise<void> {
    if (prompt.interrupted || prompt.step < prompt.releaseTo) return Promise.resolve()
    return new Promise<void>((resolve) => {
      prompt.wake = () => {
        if (!prompt.interrupted && prompt.step >= prompt.releaseTo) return
        prompt.wake = null
        resolve()
      }
    })
  }

  private send(prompt: Prompt, message: Record<string, unknown>): void {
    for (const ws of this.sockets.get(prompt.clientId) ?? []) ws.send(JSON.stringify(message))
  }

  /** A binary preview frame as ComfyUI sends it: event type 1, image format 2 (PNG), then the image. */
  private sendPreview(prompt: Prompt): void {
    const header = Buffer.alloc(8)
    header.writeUInt32BE(1, 0)
    header.writeUInt32BE(2, 4)
    const frame = Buffer.concat([header, fixtureBytes('input-4x4.png')])
    for (const ws of this.sockets.get(prompt.clientId) ?? []) ws.send(frame)
  }

  private upload(raw: Buffer, contentType: string): Record<string, unknown> {
    const boundary = /boundary=(.+)$/.exec(contentType)?.[1]
    const name = `upload-${this.inputFiles.size + 1}-${randomUUID().slice(0, 8)}.png`
    const bytes = boundary ? firstFilePart(raw, boundary) : raw
    this.inputFiles.set(name, bytes)
    return { name, subfolder: '', type: 'input' }
  }

  private deleteInput(body: { filename?: string }): Record<string, unknown> {
    const deleted = body.filename !== undefined && this.inputFiles.delete(body.filename)
    return { deleted }
  }

  private interrupt(): Record<string, unknown> {
    const running = this.prompts.find((p) => !p.done && !p.deleted)
    if (running) {
      running.interrupted = true
      running.wake?.()
    }
    return {}
  }

  private deleteQueued(body: { delete?: string[] }): Record<string, unknown> {
    for (const id of body.delete ?? []) {
      const prompt = this.prompts.find((p) => p.id === id)
      if (prompt && prompt.step === 0) prompt.deleted = true
    }
    return {}
  }

  private queueState(): Record<string, unknown> {
    const live = this.prompts.filter((p) => !p.done && !p.deleted)
    return { queue_running: live.slice(0, 1).map((p) => [0, p.id]), queue_pending: live.slice(1).map((p, i) => [i + 1, p.id]) }
  }

  private history(promptId: string): Record<string, unknown> {
    const prompt = this.prompts.find((p) => p.id === promptId)
    if (!prompt?.done) return {}
    const images = prompt.script.outputs.map((o) => ({ filename: o.filename, subfolder: '', type: 'output' }))
    const status = prompt.script.error === null ? 'success' : 'error'
    return { [promptId]: { outputs: { '9': { images } }, status: { status_str: status, completed: true } } }
  }

  private async view(url: URL, res: ServerResponse): Promise<void> {
    const output = this.outputsByName.get(url.searchParams.get('filename') ?? '')
    if (!output) {
      res.statusCode = 404
      res.end('no such output')
      return
    }
    res.setHeader('content-type', output.declaredType)
    if (output.path) {
      await pipeline(createReadStream(output.path), res)
      return
    }
    res.end(Buffer.from(output.bytes ?? new Uint8Array()))
  }
}

/** Node types whose `executed` message carries the files ComfyUI wrote. */
const OUTPUT_NODE_TYPES = new Set(['SaveImage', 'SaveAnimatedWEBP', 'SaveVideo', 'SaveWEBM', 'VHS_VideoCombine'])

/** The graph's node IDs in an order where every node comes after the nodes its inputs link to, as ComfyUI runs them. */
function executionOrder(graph: Record<string, unknown>): string[] {
  const order: string[] = []
  const visit = (id: string, path: Set<string>): void => {
    if (order.includes(id) || path.has(id) || !(id in graph)) return
    path.add(id)
    const inputs = ((graph[id] as { inputs?: Record<string, unknown> }).inputs ?? {}) as Record<string, unknown>
    for (const value of Object.values(inputs)) if (Array.isArray(value) && typeof value[0] === 'string') visit(value[0], path)
    order.push(id)
  }
  for (const id of Object.keys(graph)) visit(id, new Set())
  return order
}

function filesIn(folder: string): string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith('.part'))
    .map((entry) => entry.name)
    .sort()
}

function json(res: ServerResponse, body: unknown): void {
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/** The bytes of the first file part of a multipart body. */
function firstFilePart(raw: Buffer, boundary: string): Uint8Array {
  const marker = Buffer.from(`--${boundary}`)
  const start = raw.indexOf(marker)
  const headerEnd = raw.indexOf('\r\n\r\n', start)
  const end = raw.indexOf(marker, headerEnd)
  if (start < 0 || headerEnd < 0 || end < 0) return raw
  return raw.subarray(headerEnd + 4, end - 2)
}
