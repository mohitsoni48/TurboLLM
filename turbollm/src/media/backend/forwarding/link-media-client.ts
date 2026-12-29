// The forwarding device's HTTP client for the media host's Turbo Link façade (MGEN-C-107): job submit, status and
// cancel, the media read, list, file, delete, register and summary, the status, the NSFW judge lease, and the
// façade's media event stream. Every call is
// authorised by the link token, has a deadline, and answers either the host's status and body or `unreachable`; it
// never throws for a network failure, so a link that drops never fails a local request with an exception.
import * as nodeFs from 'node:fs'
import { readFile } from 'node:fs/promises'
import { buildUpstream, linkHeaders } from '../../../link/link-proxy'
import type { LinkRecord } from '../../../link/types'
import { type MediaClock, systemClock } from '../../clock'
import { StallWatch } from './stall-watch'

/** The file as a Blob for a multipart upload. Node 19.8 added `openAsBlob`, which reads it as it is sent; the Android
 *  bundle's Node 18 has none (a named import of it stops the bundle loading), so there the file is read whole. */
async function fileBlob(path: string, type: string): Promise<Blob> {
  const open = (nodeFs as { openAsBlob?: typeof nodeFs.openAsBlob }).openAsBlob
  return open ? open(path, { type }) : new Blob([await readFile(path)], { type })
}

export type HostAnswer<T = Record<string, unknown>> = { kind: 'answer'; status: number; body: T } | { kind: 'unreachable' }

export type HostStream = { kind: 'stream'; body: ReadableStream<Uint8Array> } | { kind: 'refused'; status: number } | { kind: 'unreachable' }

/** The host's answer to a media file read, with what a ranged answer needs relayed (DLSF-C-050). */
export type HostFile =
  | { kind: 'file'; status: 200 | 206; contentRange: string | null; body: ReadableStream<Uint8Array> }
  | { kind: 'unsatisfiable' }
  | { kind: 'refused'; status: number }
  | { kind: 'unreachable' }

/** The span a media file read asks the host for: the browser's own `Range` and `If-Range`, passed on as they came. */
export interface FileAsk {
  range?: string
  ifRange?: string
}

/** The file to register on the host: staged on this device until the host answers. */
export interface RegisterUpload {
  path: string
  mediaType: string
  details: Record<string, unknown>
}

const CALL_DEADLINE_MS = 8000
/** The register upload's total deadline. A media file read has none: it is ended only by a stall (stall-watch.ts). */
const TRANSFER_DEADLINE_MS = 30 * 60_000
const JOBS = '/v1/media-generation/jobs'
const MEDIA = '/v1/media'

export class LinkMediaClient {
  constructor(
    private readonly link: Pick<LinkRecord, 'baseUrl' | 'token'>,
    private readonly fetchImpl: typeof fetch = fetch,
    /** The media module's clock: a media file read's stall timer runs on it (DLSF-C-109). */
    private readonly clock: MediaClock = systemClock,
  ) {}

  availability(): Promise<HostAnswer> {
    return this.json('GET', '/v1/media-generation/availability')
  }

  /** The host's workflow capabilities read (media-generation/workflows MGWF-C-060.3). */
  workflowCapabilities(): Promise<HostAnswer> {
    return this.json('GET', '/v1/media-generation/workflows/capabilities')
  }

  /** Submits a job; `image` is sent as the `input_image` part of a multipart body. */
  submit(request: Record<string, unknown>, image: { bytes: Uint8Array; type: string } | null): Promise<HostAnswer> {
    if (!image) return this.json('POST', JOBS, request)
    const form = new FormData()
    form.set('request', JSON.stringify(request))
    form.set('input_image', new Blob([Buffer.from(image.bytes)], { type: image.type }), 'input')
    return this.send('POST', JOBS, form, CALL_DEADLINE_MS)
  }

  job(hostJobId: string): Promise<HostAnswer> {
    return this.json('GET', `${JOBS}/${encodeURIComponent(hostJobId)}`)
  }

  cancel(hostJobId: string): Promise<HostAnswer> {
    return this.json('POST', `${JOBS}/${encodeURIComponent(hostJobId)}/cancel`)
  }

  mediaRecord(mediaId: string): Promise<HostAnswer> {
    return this.json('GET', `${MEDIA}/${encodeURIComponent(mediaId)}`)
  }

  deleteMedia(mediaId: string): Promise<HostAnswer> {
    return this.json('DELETE', `${MEDIA}/${encodeURIComponent(mediaId)}`)
  }

  summary(): Promise<HostAnswer> {
    return this.json('GET', `${MEDIA}/summary`)
  }

  /** One page of this link identity's items on the host, with their verdict fields (media-generation/nsfw-blur). */
  mediaList(cursor: string | null): Promise<HostAnswer> {
    const query = new URLSearchParams({ limit: '200', ...(cursor ? { cursor } : {}) })
    return this.json('GET', `${MEDIA}?${query}`)
  }

  /** The host's media generation status, with its `nsfw` block. */
  status(): Promise<HostAnswer> {
    return this.json('GET', '/v1/media-generation/status')
  }

  /** Starts or withdraws this device's judge lease on the host (media-generation/nsfw-blur SF-5). */
  judge(request: { items?: string[]; wanted: boolean }): Promise<HostAnswer> {
    return this.json('POST', '/v1/media-generation/nsfw/judge', request)
  }

  async register(upload: RegisterUpload): Promise<HostAnswer> {
    const form = new FormData()
    form.set('details', JSON.stringify(upload.details))
    form.set('file', await fileBlob(upload.path, upload.mediaType), 'media')
    return this.send('POST', MEDIA, form, TRANSFER_DEADLINE_MS)
  }

  /** The item's bytes as the host streams them (the whole file, or the span `ask` names when the host honours it), or
   *  why they cannot be had. The read is ended when the host sends nothing for the stall time, and only then. */
  async mediaFile(mediaId: string, signal: AbortSignal, ask: FileAsk = {}): Promise<HostFile> {
    const stall = new StallWatch(this.clock)
    const headers = linkHeaders(this.link)
    if (ask.range !== undefined) headers.set('range', ask.range)
    if (ask.ifRange !== undefined) headers.set('if-range', ask.ifRange)
    stall.arm()
    try {
      const url = buildUpstream(this.link, `${MEDIA}/${encodeURIComponent(mediaId)}/file`)
      const response = await this.fetchImpl(url, { headers, signal: AbortSignal.any([signal, stall.signal]) })
      return fileAnswer(response, stall)
    } catch (error) {
      stall.stop()
      if (isNetworkFailure(error)) return { kind: 'unreachable' }
      throw error
    }
  }

  /** The item's thumbnail as the host's gallery makes it (media-generation/gallery, MGGL-C-050). */
  async mediaThumbnail(mediaId: string, signal: AbortSignal): Promise<HostStream> {
    return this.open(`${MEDIA}/${encodeURIComponent(mediaId)}/thumbnail`, AbortSignal.any([signal, AbortSignal.timeout(CALL_DEADLINE_MS * 4)]))
  }

  /** The façade's media event stream; it stays open until `signal` aborts or the link drops. */
  events(signal: AbortSignal): Promise<HostStream> {
    return this.open('/v1/media-generation/events', signal)
  }

  private async open(path: string, signal: AbortSignal): Promise<HostStream> {
    try {
      const response = await this.fetchImpl(buildUpstream(this.link, path), { headers: linkHeaders(this.link), signal })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        return { kind: 'refused', status: response.status }
      }
      return { kind: 'stream', body: response.body }
    } catch (error) {
      if (isNetworkFailure(error)) return { kind: 'unreachable' }
      throw error
    }
  }

  private json(method: string, path: string, body?: unknown): Promise<HostAnswer> {
    return this.send(method, path, body === undefined ? undefined : JSON.stringify(body), CALL_DEADLINE_MS)
  }

  private async send(method: string, path: string, body: string | FormData | undefined, deadlineMs: number): Promise<HostAnswer> {
    const headers = linkHeaders(this.link)
    if (typeof body === 'string') headers.set('content-type', 'application/json')
    try {
      const response = await this.fetchImpl(buildUpstream(this.link, path), { method, headers, body, signal: AbortSignal.timeout(deadlineMs) })
      return { kind: 'answer', status: response.status, body: await jsonBody(response) }
    } catch (error) {
      if (isNetworkFailure(error)) return { kind: 'unreachable' }
      throw error
    }
  }
}

async function fileAnswer(response: Response, stall: StallWatch): Promise<HostFile> {
  if ((response.status !== 200 && response.status !== 206) || !response.body) {
    stall.stop()
    await response.body?.cancel()
    return response.status === 416 ? { kind: 'unsatisfiable' } : { kind: 'refused', status: response.status }
  }
  stall.arm()
  return { kind: 'file', status: response.status, contentRange: response.headers.get('content-range'), body: stall.watch(response.body) }
}

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch (error) {
    if (error instanceof SyntaxError) return {}
    throw error
  }
}

/** A failure to reach the host or to hear its whole answer: refused, reset, timed out or cut mid-body. */
export function isNetworkFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true
  if (error instanceof TypeError) return error.message === 'fetch failed' || error.message === 'terminated'
  return typeof (error as NodeJS.ErrnoException).code === 'string'
}
