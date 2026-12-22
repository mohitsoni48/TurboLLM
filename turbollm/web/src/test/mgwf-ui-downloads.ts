// The existing Downloads list (`GET /api/v1/downloads` and its row actions) for the workflows web flows, added in
// front of the workflow fake daemon's `fetch` without changing it: media model files are ordinary download rows
// (MGWF-C-023.2), shown in Models > Discover's Downloads panel. Every request to the downloads routes is recorded and
// answered in memory; anything else goes on to the fake daemon.
//
// Assumed wire shape: a media model row is a `DownloadRecord` (web/src/lib/types.ts) whose `id` is the `downloadId`
// the capabilities read lists for that file, and which also names its set in `group` (`media-models:<mode>`, plan
// section 10, R1 `enqueueGroup({ group })`).
import { vi } from 'vitest'
import type { DownloadRecord } from '../lib/types'
import type { FakeDaemon } from './mgen-fake-daemon'
import { DEFAULT_MODELS, type Mode } from './mgwf-spec'

const PAGE_ORIGIN = 'http://localhost:3000'
const DOWNLOADS = '/api/v1/downloads'

export interface DownloadsRoute {
  readonly requests: { method: string; path: string }[]
}

export type DownloadRow = DownloadRecord & { group?: string }

/** The Downloads-list row of the `index`th manifest file of `mode`'s default set. */
export function mediaModelRow(mode: Mode, index: number, change: Partial<DownloadRow> = {}): DownloadRow {
  const model = DEFAULT_MODELS[mode][index]
  return {
    id: `dl-${mode}-${index}`,
    name: model.name,
    repo: '',
    url: `https://models.mgwf.test/${mode}/${model.name}`,
    dest: `/home/tester/ComfyUI/models/${model.folderKind}/${model.name}`,
    total: model.bytes,
    received: 0,
    status: 'downloading',
    error: null,
    bytesPerSec: 262_144,
    createdAt: '2026-12-22T10:00:00.000Z',
    group: `media-models:${mode}`,
    ...change,
  }
}

/** A chat model row of the same list: the control that the panel's own controls still show. */
export function chatModelRow(change: Partial<DownloadRow> = {}): DownloadRow {
  return {
    id: 'dl-chat-1',
    name: 'qwen-7b-q4.gguf',
    repo: 'org/qwen-7b-gguf',
    url: 'https://huggingface.co/org/qwen-7b-gguf/resolve/main/qwen-7b-q4.gguf',
    dest: '/home/tester/models/qwen-7b-q4.gguf',
    total: 4_000_000_000,
    received: 1_000_000_000,
    status: 'downloading',
    error: null,
    bytesPerSec: 5_000_000,
    createdAt: '2026-12-22T10:00:00.000Z',
    ...change,
  }
}

/** Serves `rows` as the Downloads list in front of the installed fake daemon. Undone by the daemon's `uninstall()`. */
export function serveDownloads(daemon: FakeDaemon, rows: DownloadRow[]): DownloadsRoute {
  const requests: { method: string; path: string }[] = []
  const behind = globalThis.fetch
  const downloadsFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, PAGE_ORIGIN)
    if (href.origin !== PAGE_ORIGIN || !(href.pathname === DOWNLOADS || href.pathname.startsWith(`${DOWNLOADS}/`))) return behind(input, init)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    requests.push({ method, path: href.pathname })
    daemon.requests.push({ method, href: href.href, path: href.pathname, body: null })
    const body = method === 'GET' && href.pathname === DOWNLOADS ? { downloads: rows } : { ok: true }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', downloadsFetch)
  return { requests }
}
