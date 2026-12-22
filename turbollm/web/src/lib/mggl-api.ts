// Every request the media gallery makes (seam plan section 5): the gallery listing, one item, item chats, chat filter
// options, thumbnails, the storage summary, transfer addresses, deletes, the export plan and address, and the chat
// import upload. Everything goes to the daemon with the page's credential; a refusal becomes a GalleryRefusal with the
// parent's failure category.
import type {
  ChatOption,
  ExportPlan,
  GalleryFilters,
  GalleryPage,
  GalleryRefusalBody,
  ImportCreated,
  ItemRead,
  ResolvedChat,
  StorageSummary,
  TransferAddress,
} from '../media/gallery/wire'
import { authHeaders } from './api'

const GALLERY = '/api/v1/media-generation/gallery'

/** How long a read or action may take before the page gives up on it. */
const DEADLINE_MS = 15_000

/** A request the daemon refused, with its failure category and the fields the gallery shows. A plain Error rather than
 *  api.ts's ApiError: the live stream loads this module, and screens' tests that stub api.ts must still load it. */
export class GalleryRefusal extends Error {
  readonly status: number
  readonly category: string
  readonly details: GalleryRefusalBody
  constructor(status: number, details: GalleryRefusalBody) {
    super(details.reason ?? details.message ?? `Request failed with status ${status}.`)
    this.name = 'GalleryRefusal'
    this.status = status
    this.category = details.category ?? details.code ?? 'http_error'
    this.details = details
  }
}

/** The refusal of an answer whose body is `text`: the parent's `{ error }` envelope, with `machine` and the limits read
 *  from the error or from the top level. */
export function refusalFrom(status: number, text: string): GalleryRefusal {
  const body = parsedObject(text)
  const error = (body.error && typeof body.error === 'object' ? body.error : {}) as GalleryRefusalBody
  const top = body as GalleryRefusalBody
  return new GalleryRefusal(status, {
    ...error,
    machine: error.machine ?? top.machine,
    max_bytes: error.max_bytes ?? top.max_bytes,
    max_entries: error.max_entries ?? top.max_entries,
  })
}

function parsedObject(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = text ? JSON.parse(text) : {}
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch (error) {
    if (error instanceof SyntaxError) return {}
    throw error
  }
}

function withDeadline(signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(DEADLINE_MS)
  return signal ? AbortSignal.any([signal, deadline]) : deadline
}

async function send(url: string, init: RequestInit & { signal: AbortSignal }): Promise<Response> {
  const res = await fetch(url, { ...init, headers: { Accept: 'application/json', ...authHeaders(), ...init.headers } })
  if (!res.ok) throw refusalFrom(res.status, await res.text())
  return res
}

async function readJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return (await (await send(url, { signal: withDeadline(signal) })).json()) as T
}

async function writeJson<T>(method: string, url: string, body: unknown): Promise<T> {
  const res = await send(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: withDeadline() })
  return (await res.json()) as T
}

export function listGalleryItems(filters: GalleryFilters, cursor: string | null, limit: number, signal?: AbortSignal): Promise<GalleryPage> {
  const query = new URLSearchParams({ limit: String(limit) })
  if (filters.type !== 'all') query.set('type', filters.type)
  if (filters.chat) query.set('chat', filters.chat)
  if (cursor) query.set('cursor', cursor)
  return readJson(`${GALLERY}/items?${query}`, signal)
}

/** One item's record, or the parent's deleted view once it is gone. */
export function readGalleryItem(mediaId: string, signal?: AbortSignal): Promise<ItemRead> {
  return readJson(`${GALLERY}/items/${encodeURIComponent(mediaId)}`, signal)
}

export async function resolveItemChats(ids: string[]): Promise<ResolvedChat[]> {
  return (await writeJson<{ items: ResolvedChat[] }>('POST', `${GALLERY}/chats`, { ids })).items
}

export async function readChatOptions(signal?: AbortSignal): Promise<ChatOption[]> {
  return (await readJson<{ chats: ChatOption[] }>(`${GALLERY}/chat-options`, signal)).chats
}

/** A thumbnail's bytes, with the auth header an image element's own request cannot send. */
export async function readThumbnail(mediaId: string, signal: AbortSignal): Promise<Blob> {
  const res = await send(`/api/v1/media/${encodeURIComponent(mediaId)}/thumbnail`, { signal: withDeadline(signal) })
  return res.blob()
}

export function readStorageSummary(signal?: AbortSignal): Promise<StorageSummary> {
  return readJson('/api/v1/media/summary', signal)
}

/** A short-lived address for the browser to fetch the item itself: `download` saves it, `view` plays or shows it. */
export function requestMediaAddress(mediaId: string, purpose: 'download' | 'view', timeZone: string): Promise<TransferAddress> {
  return writeJson('POST', `/api/v1/media/${encodeURIComponent(mediaId)}/address`, { purpose, tz: timeZone })
}

/** The parent's Media delete; an item already deleted answers its deleted view, which counts as done. */
export async function deleteMediaItem(mediaId: string): Promise<void> {
  await send(`/api/v1/media/${encodeURIComponent(mediaId)}`, { method: 'DELETE', signal: withDeadline() })
}

export function readExportPlan(convId: string, signal?: AbortSignal): Promise<ExportPlan> {
  return readJson(`/api/v1/conversations/${encodeURIComponent(convId)}/export-plan`, signal)
}

export function requestExportAddress(convId: string, includeMedia: boolean, timeZone: string): Promise<TransferAddress> {
  return writeJson('POST', `/api/v1/conversations/${encodeURIComponent(convId)}/export-address`, { include_media: includeMedia, tz: timeZone })
}

export interface ImportUpload {
  file: File
  withoutMedia: boolean
  /** The share of the file sent so far, 0 to 1. */
  onProgress: (sent: number) => void
  signal: AbortSignal
}

/** Sends the picked file itself to the import route, so the page never reads it (MGGL-W-003.2). No deadline: an
 *  archive may be gigabytes; the caller's signal lets go of it. */
export function uploadChatImport({ file, withoutMedia, onProgress, signal }: ImportUpload): Promise<ImportCreated> {
  return new Promise<ImportCreated>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/v1/conversations/import${withoutMedia ? '?media=skip' : ''}`)
    for (const [name, value] of Object.entries({ Accept: 'application/json', ...authHeaders() })) xhr.setRequestHeader(name, value)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(parsedObject(xhr.responseText) as unknown as ImportCreated)
      else reject(refusalFrom(xhr.status, xhr.responseText))
    }
    xhr.onerror = () => reject(new GalleryRefusal(0, { category: 'network_error', message: 'The import could not be sent.' }))
    xhr.onabort = () => reject(new DOMException('The import was let go.', 'AbortError'))
    signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(file)
  })
}

/** A small file's text, read for what the page shows before sending it (the model a chat file names). */
export function readFileText(file: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('the file could not be read'))
    reader.readAsText(file)
  })
}
