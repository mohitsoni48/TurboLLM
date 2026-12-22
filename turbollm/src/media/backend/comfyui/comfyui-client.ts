// ComfyUI's HTTP API as the media backend uses it (MGEN-C-082, MGEN-C-106, MGEN-C-113): health, prompt, input upload
// and delete, interrupt, queue delete and output download. Every request has a deadline; an output streams with the
// caller's signal, so a 2 GiB video is never held in memory.

const HEALTH_DEADLINE_MS = 3_000
const CALL_DEADLINE_MS = 30_000
const UPLOAD_DEADLINE_MS = 120_000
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

/** ComfyUI answered a call and refused it (a prompt failing its validation, SB-11): reached, but not accepted. */
export class ComfyRefusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'ComfyRefusal'
  }
}

export class ComfyClient {
  constructor(private readonly base: () => string) {}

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
    const res = await fetch(this.url('/object_info'), { signal: AbortSignal.any([signal, AbortSignal.timeout(CALL_DEADLINE_MS)]) })
    if (!res.ok) {
      await res.body?.cancel()
      return null
    }
    const listing: unknown = await res.json()
    return listing !== null && typeof listing === 'object' && !Array.isArray(listing) ? (listing as Record<string, unknown>) : null
  }

  async queuePrompt(clientId: string, graph: unknown, extraData: Record<string, unknown>): Promise<string> {
    const answer = await this.json<{ prompt_id?: string; error?: unknown }>('/prompt', { client_id: clientId, prompt: graph, extra_data: extraData })
    if (!answer.prompt_id) throw new ComfyRefusal(200, `ComfyUI refused the prompt: ${JSON.stringify(answer.error ?? answer).slice(0, 300)}`)
    return answer.prompt_id
  }

  async uploadImage(bytes: Uint8Array, type: string): Promise<UploadedInput> {
    const form = new FormData()
    const extension = type === 'image/jpeg' ? 'jpg' : type.split('/')[1]
    form.set('image', new Blob([Buffer.from(bytes)], { type }), `turbollm-input.${extension}`)
    form.set('type', 'input')
    const res = await fetch(this.url('/upload/image'), { method: 'POST', body: form, signal: AbortSignal.timeout(UPLOAD_DEADLINE_MS) })
    if (!res.ok) throw new Error(`ComfyUI refused the input image upload (${res.status})`)
    const answer = (await res.json()) as { name: string; subfolder?: string }
    return { name: answer.name, subfolder: answer.subfolder ?? '' }
  }

  /** Removes an input TurboLLM uploaded, through the gate node's route (ComfyUI's core has none). */
  async deleteInput(input: UploadedInput): Promise<void> {
    await this.json('/turbollm/input/delete', { filename: input.name, subfolder: input.subfolder })
  }

  async interrupt(): Promise<void> {
    await this.json('/interrupt', {})
  }

  async deleteQueued(promptId: string): Promise<void> {
    await this.json('/queue', { delete: [promptId] })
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

  private async json<T = unknown>(path: string, body: unknown): Promise<T> {
    const res = await fetch(this.url(path), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CALL_DEADLINE_MS),
    })
    const text = await res.text()
    if (!res.ok) throw new ComfyRefusal(res.status, `ComfyUI answered ${res.status} to ${path}: ${text.slice(0, 300)}`)
    return (text ? JSON.parse(text) : {}) as T
  }

  private url(path: string): string {
    return `${this.base().replace(/\/+$/, '')}${path}`
  }
}
