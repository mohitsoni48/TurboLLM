// The gallery's contract client (checks.md, Harness: contract client) on the routes the seam plan names
// (docs/dexter/media-generation-gallery-web-typescript-plan.md, section 5): the gallery listing, item and chat reads,
// thumbnails, transfer addresses and the transfer route, the export plan and export address, and the import route.
// One client is one credential: the owner on loopback, a remote-access credential on the ingress socket, or a Turbo
// Link token on the façade. Every call has a deadline.
import type { MediaFailure, MediaRecord } from '../../../test/test-support/contract-client'
import type { IngressCaller } from '../../../test/test-support/store-access'

const CALL_DEADLINE_MS = 60_000

export interface ItemChat {
  id: string
  title: string
  message_id: string
  branch_path: string[]
}

export interface OriginLabel {
  origin_key: string
  origin_params: Record<string, string>
}

/** One listed item: the parent's record plus what the gallery adds (plan section 5, gallery listing). */
export interface GalleryItem extends MediaRecord {
  sha256?: string
  chat: ItemChat | null
  referencing_chats: { count: number; title?: string }
  origin_label: OriginLabel | null
}

export interface GalleryPage {
  items: GalleryItem[]
  next_cursor: string | null
}

export interface Answer<T = Record<string, unknown>> {
  status: number
  headers: Headers
  body: T
  failure: MediaFailure | null
}

export interface RawAnswer {
  status: number
  headers: Headers
  bytes: Buffer
}

export interface ExportPlan {
  files: number
  bytes: number
  entries: number
  archive_bytes: number | null
  decision: 'allowed' | 'no_media' | 'too_large' | 'host_unreachable' | 'permission_denied' | string
  machine?: string
  limits?: { bytes: number; entries: number }
}

export interface ImportAnswer {
  id?: string
  skipped?: number
  error?: MediaFailure
  max_bytes?: number
  max_entries?: number
  machine?: string
}

type Send = (method: string, path: string, init: { body?: string | Uint8Array; headers?: Record<string, string> }) => Promise<Response>

export class GalleryClient {
  private constructor(
    private readonly send: Send,
    private readonly sendWithoutCredential: Send,
    private readonly mediaPrefix: string,
  ) {}

  /** The owner on loopback (no credential needed there). */
  static owner(origin: string): GalleryClient {
    const send: Send = (method, path, init) =>
      fetch(`${origin}${path}`, { method, headers: init.headers, body: init.body, signal: AbortSignal.timeout(CALL_DEADLINE_MS) })
    return new GalleryClient(send, send, '/api/v1')
  }

  /** A remote-access credential calling through the daemon's remote-access ingress. */
  static ingress(caller: IngressCaller): GalleryClient {
    return new GalleryClient(
      (method, path, init) => caller.response(method, path, init),
      (method, path, init) => caller.responseWithoutCredential(method, path, { headers: init.headers }),
      '/api/v1',
    )
  }

  /** A Turbo Link token on the façade (`/api/link/v1`), where the thumbnail and address routes are also mounted. */
  static linkFacade(origin: string, token: string): GalleryClient {
    const send: Send = (method, path, init) =>
      fetch(`${origin}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...init.headers },
        body: init.body,
        signal: AbortSignal.timeout(CALL_DEADLINE_MS),
      })
    const anonymous: Send = (method, path, init) =>
      fetch(`${origin}${path}`, { method, headers: init.headers, signal: AbortSignal.timeout(CALL_DEADLINE_MS) })
    return new GalleryClient(send, anonymous, '/api/link/v1')
  }

  listing(query: Record<string, string> = {}): Promise<Answer<GalleryPage>> {
    return this.json('GET', `/api/v1/media-generation/gallery/items${search(query)}`)
  }

  /** Every page of the gallery listing, in order. */
  async listingPages(query: Record<string, string> = {}): Promise<GalleryItem[][]> {
    const pages: GalleryItem[][] = []
    let cursor: string | null = null
    do {
      const page: Answer<GalleryPage> = await this.listing(cursor ? { ...query, cursor } : query)
      if (page.status !== 200) throw new Error(`the gallery listing answered ${page.status}: ${JSON.stringify(page.body).slice(0, 300)}`)
      pages.push(page.body.items)
      cursor = page.body.next_cursor
    } while (cursor)
    return pages
  }

  async listedIds(query: Record<string, string> = {}): Promise<string[]> {
    return (await this.listingPages(query)).flat().map((item) => item.id)
  }

  async listedItem(mediaId: string, query: Record<string, string> = {}): Promise<GalleryItem> {
    const found = (await this.listingPages(query)).flat().find((item) => item.id === mediaId)
    if (!found) throw new Error(`the gallery listing does not hold ${mediaId}`)
    return found
  }

  item(mediaId: string): Promise<Answer<GalleryItem>> {
    return this.json('GET', `/api/v1/media-generation/gallery/items/${encodeURIComponent(mediaId)}`)
  }

  resolveChats(ids: string[]): Promise<Answer<{ items: { id: string; chat: ItemChat | null; referencing_chats: { count: number } }[] }>> {
    return this.json('POST', '/api/v1/media-generation/gallery/chats', { ids })
  }

  chatOptions(): Promise<Answer<{ chats: { id: string; title: string }[] }>> {
    return this.json('GET', '/api/v1/media-generation/gallery/chat-options')
  }

  thumbnail(mediaId: string): Promise<RawAnswer> {
    return this.raw('GET', `${this.mediaPrefix}/media/${encodeURIComponent(mediaId)}/thumbnail`)
  }

  address(mediaId: string, body: { purpose: 'download' | 'view'; tz: string }): Promise<Answer<{ url: string; expires_at: number }>> {
    return this.json('POST', `${this.mediaPrefix}/media/${encodeURIComponent(mediaId)}/address`, body)
  }

  /** GET of a transfer address as the browser's download manager or media element sends it: no credential. */
  async transfer(url: string, headers: Record<string, string> = {}): Promise<RawAnswer> {
    const target = new URL(url, 'http://transfer.invalid')
    const res = await this.sendWithoutCredential('GET', `${target.pathname}${target.search}`, { headers })
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) }
  }

  /** The transfer response itself, unread, for tests that read an export as it streams. */
  async transferResponse(url: string): Promise<Response> {
    const target = new URL(url, 'http://transfer.invalid')
    return this.sendWithoutCredential('GET', `${target.pathname}${target.search}`, {})
  }

  exportPlan(conversationId: string): Promise<Answer<ExportPlan>> {
    return this.json('GET', `/api/v1/conversations/${encodeURIComponent(conversationId)}/export-plan`)
  }

  exportAddress(conversationId: string, body: { include_media: boolean; tz: string }): Promise<Answer<{ url: string }>> {
    return this.json('POST', `/api/v1/conversations/${encodeURIComponent(conversationId)}/export-address`, body)
  }

  /** The existing text-only export route (GET /export?format=export). */
  textExport(conversationId: string): Promise<RawAnswer> {
    return this.raw('GET', `/api/v1/conversations/${encodeURIComponent(conversationId)}/export?format=export`)
  }

  /** The existing import route with a JSON or archive body; `withoutMedia` is "Import without media" (`?media=skip`). */
  importFile(bytes: Uint8Array, opts: { contentType?: string; withoutMedia?: boolean } = {}): Promise<Answer<ImportAnswer>> {
    const query = opts.withoutMedia ? '?media=skip' : ''
    return this.json('POST', `/api/v1/conversations/import${query}`, bytes, opts.contentType ?? 'application/octet-stream')
  }

  importJson(body: unknown): Promise<Answer<ImportAnswer>> {
    return this.json('POST', '/api/v1/conversations/import', body)
  }

  async json<T>(method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<Answer<T>> {
    const init: { body?: string | Uint8Array; headers?: Record<string, string> } = {}
    if (body instanceof Uint8Array) init.body = body
    else if (body !== undefined) init.body = JSON.stringify(body)
    if (body !== undefined) init.headers = { 'content-type': contentType }
    const res = await this.send(method, path, init)
    const text = await res.text()
    const parsed = parseJson(text)
    const failure = (parsed as { error?: MediaFailure } | null)?.error ?? null
    return {
      status: res.status,
      headers: res.headers,
      body: (parsed ?? { raw: text.slice(0, 300) }) as T,
      failure: typeof failure === 'object' ? failure : null,
    }
  }

  private async raw(method: string, path: string): Promise<RawAnswer> {
    const res = await this.send(method, path, {})
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) }
  }
}

function search(query: Record<string, string>): string {
  const text = new URLSearchParams(query).toString()
  return text ? `?${text}` : ''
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
