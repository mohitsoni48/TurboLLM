// ComfyUI's HTTP API as the media backend uses it (MGEN-C-082, MGEN-C-106, MGEN-C-113): health, prompt, input upload
// and delete, interrupt, queue delete and output download. Every request has a deadline; an output streams with the
// caller's signal, so a 2 GiB video is never held in memory. A call that gets no answer is `ComfyUnreachable`; one
// ComfyUI answers and refuses is `ComfyRefusal`, whose message names only the call, status, error type and node IDs
// (CHEF-C-060 to CHEF-C-063, CHEF-C-106).
import { BackendRefused, BackendUnreachable } from '../contract'
import { parsedBody, readPromptId, readRefusal, refusalMessage } from './comfyui-refusal'

const HEALTH_DEADLINE_MS = 3_000
const CALL_DEADLINE_MS = 30_000
const UPLOAD_DEADLINE_MS = 120_000

/** The deadlines of ComfyUI calls; a test build shortens them through `MediaBootOptions.comfyDeadlines`. */
export interface ComfyDeadlines {
  /** A JSON call (prompt, delete, interrupt, queue). */
  callDeadlineMs?: number
  /** An input image upload. */
  uploadDeadlineMs?: number
}
/** A whole output download; the store aborts sooner on a cancel or a file past the cap. */
const VIEW_DEADLINE_MS = 30 * 60_000

export interface UploadedInput {
  name: string
  subfolder: string
}

export interface OutputFile {
  filename: string
  subfolder: string
  type: string
}

/** ComfyUI gave no answer to a call: no connection, or none within the call's deadline. */
export class ComfyUnreachable extends BackendUnreachable {
  constructor(call: string, cause: unknown) {
    super(`ComfyUI did not answer the ${call}: ${cause instanceof Error ? cause.name : 'no answer'}`, { cause })
    this.name = 'ComfyUnreachable'
  }
}

/** ComfyUI answered a call and refused it (a prompt failing its validation, SB-11; an upload it would not take):
 *  reached, but not accepted. The message is built from the call, status, error type and node IDs only. */
export class ComfyRefusal extends BackendRefused {
  constructor(
    readonly status: number,
    readonly call: string,
    readonly errorType: string | null = null,
    readonly nodeIds: readonly string[] = [],
  ) {
    super(refusalMessage(call, status, { errorType, nodeIds: [...nodeIds] }))
    this.name = 'ComfyRefusal'
  }
}

export class ComfyClient {
  private readonly callDeadlineMs: number
  private readonly uploadDeadlineMs: number

  constructor(
    private readonly base: () => string,
    deadlines: ComfyDeadlines = {},
  ) {
    this.callDeadlineMs = deadlines.callDeadlineMs ?? CALL_DEADLINE_MS
    this.uploadDeadlineMs = deadlines.uploadDeadlineMs ?? UPLOAD_DEADLINE_MS
  }

  /** Whether ComfyUI answers at its address. */
  async answers(): Promise<boolean> {
    try {
      const res = await fetch(this.url('/system_stats'), { signal: AbortSignal.timeout(HEALTH_DEADLINE_MS) })
      await res.body?.cancel()
      return res.ok
    } catch (error) {
      if (error instanceof Error) return false
      throw error
    }
  }

  /** The node definition listing (`GET /object_info`), or null when ComfyUI gives no usable one (SF-26). */
  async objectInfo(signal: AbortSignal): Promise<Record<string, unknown> | null> {
    const res = await fetch(this.url('/object_info'), { signal: AbortSignal.any([signal, AbortSignal.timeout(this.callDeadlineMs)]) })
    if (!res.ok) {
      await res.body?.cancel()
      return null
    }
    const listing: unknown = await res.json()
    return listing !== null && typeof listing === 'object' && !Array.isArray(listing) ? (listing as Record<string, unknown>) : null
  }

  /** Queues a prompt and answers its ID; an answer object without one is a refusal (CHEF-C-106). An answer that is not
   *  an object at all is not ComfyUI's and is an error of neither kind (CHEF-C-063.2). */
  async queuePrompt(clientId: string, graph: unknown, extraData: Record<string, unknown>): Promise<string> {
    const answer = await this.json('/prompt', { client_id: clientId, prompt: graph, extra_data: extraData }, 'prompt')
    if (!isAnswerObject(answer)) throw new Error(`ComfyUI answered the prompt with ${answer === null ? 'null' : typeof answer}, not an object`)
    const promptId = readPromptId(answer)
    if (promptId === null) {
      const facts = readRefusal(answer)
      throw new ComfyRefusal(200, 'prompt', facts.errorType, facts.nodeIds)
    }
    return promptId
  }

  /** Uploads the input image; a non-success answer is a refusal naming the upload and its status (CHEF-C-061). */
  async uploadImage(bytes: Uint8Array, type: string): Promise<UploadedInput> {
    const form = new FormData()
    const extension = type === 'image/jpeg' ? 'jpg' : type.split('/')[1]
    form.set('image', new Blob([Buffer.from(bytes)], { type }), `turbollm-input.${extension}`)
    form.set('type', 'input')
    const call = 'input image upload'
    const { status, text } = await this.answer('/upload/image', { method: 'POST', body: form }, this.uploadDeadlineMs, call)
    if (status < 200 || status >= 300) throw new ComfyRefusal(status, call)
    const answer = JSON.parse(text) as { name: string; subfolder?: string }
    return { name: answer.name, subfolder: answer.subfolder ?? '' }
  }

  /** Removes an input TurboLLM uploaded, through the gate node's route (ComfyUI's core has none). */
  async deleteInput(input: UploadedInput): Promise<void> {
    await this.json('/turbollm/input/delete', { filename: input.name, subfolder: input.subfolder }, 'input delete')
  }

  async interrupt(): Promise<void> {
    await this.json('/interrupt', {}, 'interrupt')
  }

  async deleteQueued(promptId: string): Promise<void> {
    await this.json('/queue', { delete: [promptId] }, 'queue delete')
  }

  /** An output file's bytes as a stream. */
  async view(file: OutputFile, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type })
    const deadline = AbortSignal.timeout(VIEW_DEADLINE_MS)
    const res = await fetch(this.url(`/view?${query}`), { signal: signal ? AbortSignal.any([signal, deadline]) : deadline })
    if (!res.ok || !res.body) throw new Error(`ComfyUI did not return output ${file.filename} (${res.status})`)
    return res.body
  }

  /** The websocket address for `clientId`. */
  socketUrl(clientId: string): string {
    const url = new URL(this.url('/ws'))
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('clientId', clientId)
    return url.toString()
  }

  /** POSTs `body` as JSON and answers the parsed answer; a non-success status is a refusal. A success answer that is
   *  not JSON is an error of neither kind (thrown as the SyntaxError). */
  private async json(path: string, body: unknown, call: string): Promise<unknown> {
    const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    const { status, text } = await this.answer(path, init, this.callDeadlineMs, call)
    if (status < 200 || status >= 300) {
      const facts = readRefusal(parsedBody(text))
      throw new ComfyRefusal(status, call, facts.errorType, facts.nodeIds)
    }
    return text ? JSON.parse(text) : {}
  }

  /** The status and body text of a call within `deadlineMs`; no connection or no whole answer in time is
   *  `ComfyUnreachable`. */
  private async answer(path: string, init: RequestInit, deadlineMs: number, call: string): Promise<{ status: number; text: string }> {
    try {
      const res = await fetch(this.url(path), { ...init, signal: AbortSignal.timeout(deadlineMs) })
      return { status: res.status, text: await res.text() }
    } catch (error) {
      throw new ComfyUnreachable(call, error)
    }
  }

  private url(path: string): string {
    return `${this.base().replace(/\/+$/, '')}${path}`
  }
}

function isAnswerObject(answer: unknown): answer is Record<string, unknown> {
  return answer !== null && typeof answer === 'object' && !Array.isArray(answer)
}
