// The harness's contract client (checks.md, Harness): calls the media generation contract surface of a daemon over
// HTTP as a chosen credential, on the routes the seam plan names (plan section 5). Every call has a deadline.
import { readFileSync } from 'node:fs'

/** A failure body (plan section 3, `http/refusal.ts`). */
export interface MediaFailure {
  category: string
  code: string
  reason: string
  fields?: { field: string; rule: string; reason: string }[]
  capability?: string
  machine?: string
}

export interface CallResult<T = Record<string, unknown>> {
  status: number
  body: T
  failure: MediaFailure | null
}

export type Mode = 'text_to_image' | 'text_to_video' | 'image_to_image' | 'image_to_video'

export interface SubmitBody {
  mode: Mode
  prompt: string
  negative_prompt?: string
  width?: number
  height?: number
  length_s?: number
  seed?: number | null
  steps?: number
  workflow_id?: string
  origin: { kind: 'chat'; conversation: string; message: string } | { kind: 'api'; request: string } | { kind: string; [k: string]: unknown }
  request_key?: string
}

export interface InputImage {
  bytes: Uint8Array
  filename: string
  declaredType: string
}

const CALL_DEADLINE_MS = 30_000

/** The contract surface of one daemon, as one credential (headers carry the credential; none = owner on loopback). */
export class ContractClient {
  constructor(
    readonly origin: string,
    private readonly headers: Record<string, string> = {},
    private readonly prefix = '/api/v1',
  ) {}

  /** The same client through the Turbo Link façade (`/api/link/v1`) with a link token. */
  static linkFacade(origin: string, token: string): ContractClient {
    return new ContractClient(origin, { Authorization: `Bearer ${token}` }, '/api/link/v1')
  }

  availability(): Promise<CallResult> {
    return this.call('GET', '/media-generation/availability')
  }

  submit(body: SubmitBody, input?: InputImage): Promise<CallResult<{ id: string; state: string; jobs_ahead: number }>> {
    if (!input) return this.call('POST', '/media-generation/jobs', body)
    const form = new FormData()
    form.set('request', JSON.stringify(body))
    form.set('input_image', new Blob([Buffer.from(input.bytes)], { type: input.declaredType }), input.filename)
    return this.call('POST', '/media-generation/jobs', form)
  }

  status(jobId: string): Promise<CallResult<JobSnapshot>> {
    return this.call('GET', `/media-generation/jobs/${encodeURIComponent(jobId)}`)
  }

  preview(jobId: string): Promise<CallResult> {
    return this.call('GET', `/media-generation/jobs/${encodeURIComponent(jobId)}/preview`)
  }

  cancel(jobId: string): Promise<CallResult<{ state: string }>> {
    return this.call('POST', `/media-generation/jobs/${encodeURIComponent(jobId)}/cancel`)
  }

  queue(): Promise<CallResult<QueueSnapshot>> {
    return this.call('GET', '/media-generation/queue')
  }

  modelWait(): Promise<CallResult<ModelWaitState>> {
    return this.call('GET', '/media-generation/model-wait')
  }

  generationStatus(): Promise<CallResult> {
    return this.call('GET', '/media-generation/status')
  }

  mediaRead(mediaId: string): Promise<CallResult<MediaRecord>> {
    return this.call('GET', `/media/${encodeURIComponent(mediaId)}`)
  }

  /** The bytes and content type of a media file. */
  async mediaFile(mediaId: string): Promise<{ status: number; type: string; bytes: Buffer }> {
    const res = await fetch(`${this.origin}${this.prefix}/media/${encodeURIComponent(mediaId)}/file`, {
      headers: this.headers,
      signal: AbortSignal.timeout(CALL_DEADLINE_MS),
    })
    return { status: res.status, type: res.headers.get('content-type') ?? '', bytes: Buffer.from(await res.arrayBuffer()) }
  }

  list(query: Record<string, string> = {}): Promise<CallResult<{ items: MediaRecord[]; next_cursor: string | null }>> {
    const search = new URLSearchParams(query).toString()
    return this.call('GET', `/media${search ? `?${search}` : ''}`)
  }

  /** Every page of a listing, in order, as item IDs. */
  async listAllPages(query: Record<string, string> = {}): Promise<string[][]> {
    const pages: string[][] = []
    let cursor: string | null = null
    do {
      const page: CallResult<{ items: MediaRecord[]; next_cursor: string | null }> = await this.list(
        cursor ? { ...query, cursor } : query,
      )
      if (page.status !== 200) throw new Error(`listing answered ${page.status}: ${JSON.stringify(page.body)}`)
      pages.push(page.body.items.map((item) => item.id))
      cursor = page.body.next_cursor
    } while (cursor)
    return pages
  }

  deleteMedia(mediaId: string): Promise<CallResult> {
    return this.call('DELETE', `/media/${encodeURIComponent(mediaId)}`)
  }

  register(file: { bytes: Uint8Array; filename: string; declaredType: string }, details: RegisterDetails): Promise<CallResult<MediaRecord>> {
    const form = new FormData()
    form.set('details', JSON.stringify(details))
    form.set('file', new Blob([Buffer.from(file.bytes)], { type: file.declaredType }), file.filename)
    return this.call('POST', '/media', form)
  }

  /** Registers a file streamed from disk (the 2 GiB size-limit files). */
  registerFromDisk(path: string, declaredType: string, details: RegisterDetails): Promise<CallResult<MediaRecord>> {
    return this.register({ bytes: readFileSync(path), filename: path.split('/').pop() ?? 'file', declaredType }, details)
  }

  summary(): Promise<CallResult<StorageSummary>> {
    return this.call('GET', '/media/summary')
  }

  settings(): Promise<CallResult> {
    return this.call('GET', '/settings')
  }

  patchSettings(patch: Record<string, unknown>): Promise<CallResult> {
    return this.call('PATCH', '/settings', patch)
  }

  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<CallResult<T>> {
    const init: RequestInit = { method, headers: { ...this.headers }, signal: AbortSignal.timeout(CALL_DEADLINE_MS) }
    if (body instanceof FormData) init.body = body
    else if (body !== undefined) {
      init.body = JSON.stringify(body)
      ;(init.headers as Record<string, string>)['content-type'] = 'application/json'
    }
    const res = await fetch(`${this.origin}${this.prefix}${path}`, init)
    const text = await res.text()
    const parsed = parseJson(text)
    const failure = (parsed as { error?: MediaFailure } | null)?.error ?? null
    return { status: res.status, body: (parsed ?? { raw: text.slice(0, 200) }) as T, failure: typeof failure === 'object' ? failure : null }
  }
}

function parseJson(text: string): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export interface JobSnapshot {
  id: string
  state: string
  stage: string | null
  step: number | null
  total: number | null
  percent: number | null
  jobs_ahead: number
  preview: string | null
  media_ids: string[]
  record: JobRecord
  end?: { media_ids?: string[]; category?: string; reason?: string }
}

export interface JobRecord {
  id: string
  origin: Record<string, unknown>
  credential: string
  request_key: string | null
  mode: Mode
  requested: Record<string, unknown>
  resolved: Record<string, unknown>
  workflow: { name: string; version: string } | null
  ignored_fields: string[]
  media_ids: string[]
  category: string | null
  reason: string | null
  timestamps: Record<string, number>
  state: string
}

export interface QueueSnapshot {
  phase: 'idle' | 'running' | 'reloading'
  hold_reason: 'queue' | 'gate_node' | 'both' | null
  running: { id: string; stage: string; percent: number | null } | null
  queued: number
  jobs: JobSnapshot[]
  model?: string | null
}

export interface ModelWaitState {
  held: boolean
  reads: string | null
  count: number | null
  model: string | null
}

export interface MediaRecord {
  id: string
  deleted?: boolean
  reason?: string
  origin: Record<string, unknown>
  job_id: string | null
  mode: string | null
  resolved: Record<string, unknown> | null
  prompt?: string | null
  workflow: { name: string; version: string } | null
  media_type: string
  bytes: number
  width: number | null
  height: number | null
  duration_s: number | null
  created_at: number
}

export interface RegisterDetails {
  origin: Record<string, unknown>
  request_key?: string
  mode?: string
  prompt?: string
}

export interface StorageSummary {
  total: { count: number; bytes: number }
  image: { count: number; bytes: number }
  video: { count: number; bytes: number }
  host_unreachable?: { machine: string }
}
