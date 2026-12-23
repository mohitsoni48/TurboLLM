// The existing Downloads list (`GET /api/v1/downloads` and its row actions) for the workflows web flows, added in
// front of the workflow fake daemon's `fetch` without changing it: media model files are ordinary download rows
// (MGWF-C-023.2), shown in Models > Discover's Downloads panel. Every request to the downloads routes is recorded and
// answered in memory; anything else goes on to the fake daemon.
//
// Assumed wire shape: a media model row is a `DownloadRecord` (web/src/lib/types.ts) whose `id` is the `downloadId`
// the capabilities read lists for that file, and which also names its set in `group` (`media-models:<mode>`, plan
// section 10, R1 `enqueueGroup({ group })`).
import type { DownloadRecord } from '../lib/types'
import type { FakeDaemon } from './mgen-fake-daemon'
import { fakeDaemonTable, PAGE_ORIGIN } from './fake-daemon-table'
import { DEFAULT_MODELS, type Mode } from './mgwf-spec'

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

/** Serves `rows` as the Downloads list on the route table's downloads layer, in front of the installed fake daemon
 *  (whose request log records these requests too). Undone by the daemon's `uninstall()`. */
export function serveDownloads(_daemon: FakeDaemon, rows: DownloadRow[]): DownloadsRoute {
  const requests: { method: string; path: string }[] = []
  fakeDaemonTable().route('downloads', ({ method, url }) => {
    if (url.origin !== PAGE_ORIGIN || !(url.pathname === DOWNLOADS || url.pathname.startsWith(`${DOWNLOADS}/`))) return null
    requests.push({ method, path: url.pathname })
    const body = method === 'GET' && url.pathname === DOWNLOADS ? { downloads: rows } : { ok: true }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return { requests }
}
