// The harness of media-generation/api checks.md for the image, video and job checks: the api-daemon (a real daemon
// whose `/v1` mount is the gateway's single dispatcher, behind the credential middleware and body cap, with
// test-backend as the media backend), the http client as a chosen caller (loopback, an ungranted key, a remote-access
// credential on the ingress), the approved vector files of the API, and its Strings and Values tables. Every request
// can be held open, aborted at a chosen moment and awaited; "no job is created" is read from the parent queue
// snapshot and the backend's acceptances, as checks.md's pass rules say.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { generateApiKey } from '../../../../auth'
import type { ApiKey, Config } from '../../../../config/config'
import type { QueueSnapshot } from '../../../test/test-support/contract-client'
import { bootMediaDaemon, type MediaClock, type MediaDaemon } from '../../../test/test-support/media-daemon'
import { IngressCaller } from '../../../test/test-support/store-access'
import { type RenderScript, TestBackend } from '../../../test/test-support/test-backend'
import type { EventLog } from '../../../test/test-support/event-log'

const API_SPEC = fileURLToPath(new URL('../../../../../../specs/media-generation/api/', import.meta.url))
const PARENT_SPEC = fileURLToPath(new URL('../../../../../../specs/media-generation/', import.meta.url))

/** The numbers of the API's Values table (common.md) the tests use. */
export const MGAP_VALUES = {
  nMax: 1,
  listDefaultLimit: 20,
  listMaxLimit: 100,
  idempotencyKeyMaxChars: 255,
  disconnectGraceS: 60,
} as const

export interface VectorCase<I = Record<string, unknown>, E = Record<string, unknown>> {
  id: string
  note: string
  input: I
  expect: E
}

export interface VectorFile<I = Record<string, unknown>, E = Record<string, unknown>> {
  function: string
  description: string
  cases: VectorCase<I, E>[]
}

/** One API vector file by its function name, for example `mgap_request`. */
export function loadApiVectors<I = Record<string, unknown>, E = Record<string, unknown>>(name: string): VectorFile<I, E> {
  return JSON.parse(readFileSync(join(API_SPEC, 'validation', 'vectors', `${name}.json`), 'utf8')) as VectorFile<I, E>
}

/** The bytes of an API fixture (`video-with-metadata.mp4`). */
export function apiFixtureBytes(name: string): Buffer {
  return readFileSync(join(API_SPEC, 'validation', 'fixtures', name))
}

const MGAP_ID = /\bMGAP-C-\d{3}(?:\.\d+)?\b/g

/** The test name `<criterion IDs> vector:<file>/<case id> <note>`; IDs come from the note, else `fallback`. */
export function vectorTestName(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>, fallback: string): string {
  const ids = entry.note.match(MGAP_ID) ?? []
  const named = ids.length > 0 ? ids.join(' ') : fallback
  return `${named} vector:${file.function}/${entry.id} ${entry.note.replace(/^(?:MGAP-C-\d{3}(?:\.\d+)?\s+)+/, '')}`
}

/** A vector text field: plain, or `{repeat, count}` for a long text. */
export function vectorText(value: unknown): unknown {
  if (value && typeof value === 'object' && 'repeat' in value && 'count' in value) {
    const long = value as { repeat: string; count: number }
    return long.repeat.repeat(long.count)
  }
  return value
}

/** The English text of every `string:mgen.*` (parent) and `string:mgap.*` (API) key. */
export function specStrings(): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const file of [join(PARENT_SPEC, 'common.md'), join(API_SPEC, 'common.md')]) {
    for (const match of readFileSync(file, 'utf8').matchAll(/^\| `string:(mg[a-z]+\.[a-z_.]+)` \| (.+) \|$/gm)) strings[match[1]] = match[2]
  }
  return strings
}

/** A string with its `{placeholders}` filled. */
export function filled(key: string, values: Record<string, string | number> = {}): string {
  const text = specStrings()[key]
  assert.ok(text !== undefined, `the spec has no string ${key}`)
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole))
}

/** An HTTP answer as the http client records it. */
export interface ApiAnswer {
  status: number
  headers: Headers
  text: string
  body: Record<string, unknown>
}

/** A request held open: its answer once it comes, whether it has come, and the client's abort. */
export interface OpenRequest {
  answer: Promise<ApiAnswer>
  /** The answer's status and headers as soon as they arrive, before the body. */
  headers: Promise<Response>
  isAnswered(): boolean
  abort(): void
}

export interface FilePart {
  field: string
  bytes: Uint8Array
  filename?: string
  type?: string
}

type Send = (method: string, path: string, init: { body?: Uint8Array | string; headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>

/** The http client of checks.md as one caller. It sets no deadline of its own: a held request stays open until it is
 *  answered or the test aborts it. */
export class ApiClient {
  constructor(
    private readonly send: Send,
    private readonly credential: Record<string, string> = {},
  ) {}

  /** A loopback caller with no key, or with `key` as its bearer credential. */
  static loopback(origin: string, key?: string): ApiClient {
    const send: Send = (method, path, init) => fetch(`${origin}${path}`, { method, ...init })
    return new ApiClient(send, key ? { Authorization: `Bearer ${key}` } : {})
  }

  /** A remote-access credential arriving on the remote-access ingress. */
  static remote(caller: IngressCaller): ApiClient {
    return new ApiClient((method, path, init) => caller.response(method, path, init))
  }

  json(method: string, path: string, body: unknown, headers: Record<string, string> = {}): OpenRequest {
    return this.open(method, path, { body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
  }

  async multipart(path: string, fields: Record<string, string>, files: FilePart[], headers: Record<string, string> = {}): Promise<OpenRequest> {
    const form = new FormData()
    for (const [name, value] of Object.entries(fields)) form.append(name, value)
    for (const file of files) form.append(file.field, new Blob([Buffer.from(file.bytes)], { type: file.type ?? 'image/png' }), file.filename ?? 'upload.png')
    const encoded = new Request('http://form.invalid/', { method: 'POST', body: form })
    const body = new Uint8Array(await encoded.arrayBuffer())
    return this.open('POST', path, { body, headers: { 'content-type': encoded.headers.get('content-type') ?? '', ...headers } })
  }

  get(path: string, headers: Record<string, string> = {}): Promise<ApiAnswer> {
    return this.open('GET', path, { headers }).answer
  }

  /** A GET whose body is binary (video content): the status, the headers and the exact bytes, read once. */
  async download(path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Headers; bytes: Buffer }> {
    const res = await this.send('GET', path, { headers: { ...this.credential, ...headers }, signal: new AbortController().signal })
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) }
  }

  delete(path: string): Promise<ApiAnswer> {
    return this.open('DELETE', path, { headers: {} }).answer
  }

  open(method: string, path: string, init: { body?: Uint8Array | string; headers: Record<string, string> }): OpenRequest {
    const abort = new AbortController()
    let answered = false
    const headers = this.send(method, path, { body: init.body, headers: { ...this.credential, ...init.headers }, signal: abort.signal })
    const answer = headers.then(async (res) => {
      const text = await res.text()
      answered = true
      return { status: res.status, headers: res.headers, text, body: parsedBody(text) }
    })
    answer.catch(() => {})
    return { answer, headers, isAnswered: () => answered, abort: () => abort.abort() }
  }
}

function parsedBody(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { value: parsed }
  } catch (error) {
    if (error instanceof SyntaxError) return { raw: text.slice(0, 300) }
    throw error
  }
}

/** The OpenAI error object of an answer. */
export function errorOf(answer: ApiAnswer): { message?: string; type?: string; param?: string | null; code?: string | null } {
  return (answer.body.error ?? {}) as { message?: string; type?: string; param?: string | null; code?: string | null }
}

/** Fails unless `answer` is the refusal `{status, code}` (and `param` when given), naming the answer when not. */
export function assertRefused(answer: ApiAnswer, expected: { status: number; code: string; param?: string; type?: string }, what: string): void {
  const error = errorOf(answer)
  const seen: Record<string, unknown> = { status: answer.status, code: error.code }
  const wanted: Record<string, unknown> = { status: expected.status, code: expected.code }
  if (expected.param !== undefined) {
    seen.param = error.param
    wanted.param = expected.param
  }
  if (expected.type !== undefined) {
    seen.type = error.type
    wanted.type = expected.type
  }
  assert.deepEqual(seen, wanted, `${what}: answered ${answer.status} ${answer.text.slice(0, 300)}`)
}

/** The `turbollm` block of an image answer. */
export interface TurbollmBlock {
  job_id: string
  media_ids: string[]
  mode: string
  size: string
  seed: number
  steps: number
  workflow: { name: string; version: string }
  ignored_fields: string[]
}

export function turbollmOf(answer: ApiAnswer): TurbollmBlock {
  assert.equal(answer.status, 200, `the image request answered ${answer.status} ${answer.text.slice(0, 300)}`)
  return answer.body.turbollm as TurbollmBlock
}

export function dataOf(answer: ApiAnswer): { b64_json?: string; url?: string }[] {
  return (answer.body.data ?? []) as { b64_json?: string; url?: string }[]
}

/** One api-daemon with test-backend, its event subscriber and its callers. */
export interface ApiWorld {
  daemon: MediaDaemon
  backend: TestBackend
  events: EventLog
  /** The http client as a loopback caller with no key. */
  loopback: ApiClient
  /** Opens a remote-access credential with `capabilities` on the ingress; answers its client, key ID and raw caller. */
  remote(capabilities?: string[]): { client: ApiClient; keyId: string; caller: IngressCaller }
  /** Adds an owner API key with no grant; answers its loopback client and key ID. */
  ungranted(): { client: ApiClient; keyId: string }
  /** The daemon's real stop (once, whether a restart step or the teardown asks first). */
  stop(): Promise<void>
}

export interface ApiWorldOptions {
  clock?: MediaClock
  configure?: (c: Config) => void
  /** Scripts for the first jobs test-backend accepts, in order. */
  scripts?: Partial<RenderScript>[]
}

/** Boots the api-daemon with test-backend as the media backend; stopped in teardown. */
export async function bootApiWorld(t: TestContext, opts: ApiWorldOptions = {}): Promise<ApiWorld> {
  const backend = new TestBackend()
  backend.sharesGpuWithChat = false
  for (const script of opts.scripts ?? []) backend.next(script)
  const daemon = await bootMediaDaemon({ backends: { test: backend }, clock: opts.clock, sharesGpu: false, configure: opts.configure })
  const events = daemon.subscribe()
  const callers: IngressCaller[] = []
  let stopping: Promise<void> | null = null
  const stop = () => {
    stopping ??= (async () => {
      for (const caller of callers.reverse()) caller.close()
      await daemon.stop()
    })()
    return stopping
  }
  t.after(stop)
  assert.equal(await events.opened, 200, 'the event channel opened')
  return {
    daemon,
    backend,
    events,
    loopback: ApiClient.loopback(daemon.origin),
    stop,
    remote(capabilities = ['media:generate']) {
      const caller = IngressCaller.open(daemon, capabilities)
      callers.push(caller)
      const key = daemon.deps.store.read().apiKeys.at(-1)
      assert.ok(key, 'the remote credential was stored')
      return { client: ApiClient.remote(caller), keyId: key.id, caller }
    },
    ungranted() {
      const { full, hash, prefix } = generateApiKey()
      const key: ApiKey = { id: randomUUID(), name: 'tool key', hash, prefix, createdAt: new Date().toISOString(), lastUsedAt: null }
      daemon.deps.store.update((c) => {
        c.apiKeys.push(key)
      })
      return { client: ApiClient.loopback(daemon.origin, full), keyId: key.id }
    },
  }
}

/** What "no job is created" is read from: the parent queue's job IDs and the backend's acceptance count. */
export interface JobFootprint {
  queued: string[]
  accepted: number
}

export async function jobFootprint(world: ApiWorld): Promise<JobFootprint> {
  return { queued: (await queueSnapshot(world)).jobs.map((job) => job.id), accepted: world.backend.accepted.length }
}

export async function queueSnapshot(world: { daemon: MediaDaemon }): Promise<QueueSnapshot> {
  const snapshot = await world.daemon.client.queue()
  assert.equal(snapshot.status, 200, `the queue snapshot answered ${snapshot.status}`)
  return snapshot.body
}

/** Resolves with the ID of the first job the queue holds that is not in `known`, polling each turn of the event loop
 *  until one appears; fails at the deadline, or at once when `request` was answered without making one. */
export async function newJobId(world: ApiWorld, known: readonly string[], what: string, request?: OpenRequest, deadlineMs = 15_000): Promise<string> {
  const limit = performance.now() + deadlineMs
  for (;;) {
    const fresh = (await queueSnapshot(world)).jobs.find((job) => !known.includes(job.id))
    if (fresh) return fresh.id
    if (request?.isAnswered()) {
      const answer = await request.answer
      assert.fail(`${what}: answered ${answer.status} ${answer.text.slice(0, 300)} and made no job`)
    }
    if (performance.now() > limit) assert.fail(`${what}: no new job appeared in the queue within ${deadlineMs} ms`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/** Polls `done` each turn of the event loop until it holds, failing with `what` at the deadline. */
export async function until(done: () => boolean | Promise<boolean>, what: string, deadlineMs = 15_000): Promise<void> {
  const limit = performance.now() + deadlineMs
  while (!(await done())) {
    if (performance.now() > limit) assert.fail(`${what}: not reached within ${deadlineMs} ms`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

/** The parent job status read of one job. */
export async function jobStatus(world: { daemon: MediaDaemon }, jobId: string) {
  const status = await world.daemon.client.status(jobId)
  assert.equal(status.status, 200, `the status of ${jobId} answered ${status.status} ${JSON.stringify(status.body)}`)
  return status.body
}

/** A held render: test-backend stops before its first step until the test releases it. */
export const HELD: Partial<RenderScript> = { holdBeforeStep: 0 }

/** The video fixture as test-backend's output. */
export function videoOutput(): Partial<RenderScript> {
  return { outputs: [{ name: 'ComfyUI_00001_.mp4', declaredType: 'video/mp4', bytes: apiFixtureBytes('video-with-metadata.mp4') }] }
}

/** Installs a workflow `id` for `mode` beside the mode's default: a copy of the default under another ID and name, as
 *  an imported workflow is stored (media-generation/workflows' store), so the parent resolves `workflow_id: id`. */
export function installWorkflow(world: ApiWorld, mode: string, id: string, name: string): void {
  const workflows = world.daemon.deps.media?.module.workflows
  assert.ok(workflows, 'the media host has its workflows module')
  const shipped = workflows.catalog.defaultNow(mode as never).record
  workflows.catalog.store.save({ ...shipped, id, name, kind: 'imported' })
}

/** A pattern matching a string with any text in place of its `{placeholders}` (one the spec leaves to the build). */
export function stringPattern(key: string): RegExp {
  const text = specStrings()[key]
  assert.ok(text !== undefined, `the spec has no string ${key}`)
  const escaped = text.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^${escaped.join('.+')}$`)
}

/** The observation window of a negative check ("nothing reached it"): an effect that would happen has had this long. */
export const NEGATIVE_WINDOW_MS = 1_000
