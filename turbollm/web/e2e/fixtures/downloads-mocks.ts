import type { Page } from '@playwright/test'
import type { ModelEntry, ModelsList } from '@contract/models'
import type { DownloadRecord, HfRepoDetail, HfRepoFile, HfSearchRows } from '../../src/lib/types'

// Network mocks for Models → Discover and its Downloads panel, for one model file. Like models-mocks.ts, only
// the endpoints the specs need are fulfilled here; every other call goes to the daemon the e2e job runs. The
// answers and their order are the ones a real daemon gave for a small Hugging Face file.

export const REPO = 'bartowski/SmolLM2-135M-Instruct-GGUF'

export const REPO_FILE: HfRepoFile = {
  name: 'SmolLM2-135M-Instruct-Q6_K.gguf',
  quant: 'Q6_K',
  sizeBytes: 138_000_000,
  parts: 1,
  mmproj: false,
  sha256: 'a'.repeat(64),
  url: `https://huggingface.co/${REPO}/resolve/main/SmolLM2-135M-Instruct-Q6_K.gguf`,
  downloaded: false,
  localKey: null,
}

export const DOWNLOAD_ID = 'dl-e2e-0'

export interface Downloads {
  /** Every request that changes a download, in order: `POST /api/v1/downloads/dl-e2e-0/pause`. */
  readonly writes: string[]
  /** The body of the request that started the download. */
  readonly startBody: unknown
  /** The transfer goes on (or a queued one starts) and has `received` bytes. */
  receive(received: number): void
  /** The transfer breaks off: the row says why, and keeps what it has. */
  fail(reason: string): void
  /** The transfer ends and the rescan after it: the row is done, and the models list and the repo have the file. */
  finish(): void
}

/** Mocks the search, the repo and the one download of {@link REPO_FILE}. `received` starts the test with the
 *  download already running at that many bytes; without it there is none until the page asks for one.
 *  `library` is what the models list holds, and `added` what a finished download adds to it.
 *
 *  The page gets no events: the daemon's stream is cut off, or a real download there would make the page read the
 *  list again. The daemon announces a start, a pause, a resume and the end, but not the progress in between: that
 *  the page sees on its next read of the list, which it repeats while a row is queued or downloading. Call before
 *  `page.goto(...)`. */
export async function mockDownloads(
  page: Page,
  { received, library = [], added }: { received?: number; library?: ModelEntry[]; added?: ModelEntry } = {},
): Promise<Downloads> {
  let row: DownloadRecord | undefined = received === undefined ? undefined : newRow('downloading', received)
  let startBody: unknown
  const writes: string[] = []
  const current = (): DownloadRecord => {
    if (!row) throw new Error('No download was started.')
    return row
  }

  await page.route('**/api/v1/events', (route) => route.abort())
  await page.route('**/api/v1/hf/search?*', (route) => {
    const found: HfSearchRows = {
      results: [{ repo: REPO, downloads: 1000, likes: 10, updatedAt: '2026-07-24T10:00:00.000Z', gated: false, tags: ['gguf'], localCount: 0 }],
    }
    return route.fulfill({ json: found })
  })
  await page.route(`**/api/v1/hf/models/${REPO}`, (route) => {
    const local = row?.status === 'done' ? added : undefined
    const file: HfRepoFile = { ...REPO_FILE, downloaded: !!local, localKey: local?.key ?? null }
    const detail: HfRepoDetail = { repo: REPO, gated: false, license: 'apache-2.0', downloads: 1000, likes: 10, card: '', files: [file] }
    return route.fulfill({ json: detail })
  })
  await page.route('**/api/v1/models', (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const done = row?.status === 'done'
    const list: ModelsList = {
      models: done && added ? [...library, added] : library,
      scanning: false,
      lastScanAt: done ? '2026-07-24T10:00:10.000Z' : '2026-07-24T10:00:00.000Z',
    }
    return route.fulfill({ json: list })
  })
  await page.route(
    (url) => url.pathname === '/api/v1/downloads' || url.pathname.startsWith('/api/v1/downloads/'),
    (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (request.method() === 'GET') return route.fulfill({ json: { downloads: row ? [row] : [] } })

      writes.push(`${request.method()} ${path}`)
      if (path === '/api/v1/downloads') {
        startBody = request.postDataJSON()
        row = newRow('downloading', 0)
        return route.fulfill({ status: 202, json: { downloads: [row], existing: [] } })
      }
      if (path === `/api/v1/downloads/${DOWNLOAD_ID}/pause`) {
        row = { ...current(), status: 'paused', bytesPerSec: 0 }
        return route.fulfill({ json: { ok: true } })
      }
      if (path === `/api/v1/downloads/${DOWNLOAD_ID}/resume`) {
        // Queued first: the daemon reads the part it already has before it asks for the rest.
        row = { ...current(), status: 'queued', error: null }
        return route.fulfill({ json: { ok: true } })
      }
      if (path === `/api/v1/downloads/${DOWNLOAD_ID}` && request.method() === 'DELETE') {
        row = undefined
        return route.fulfill({ json: { ok: true } })
      }
      return route.fulfill({ status: 404, json: { error: { code: 'no_such_download', message: 'No download with that id.' } } })
    },
  )

  return {
    writes,
    get startBody() { return startBody },
    receive(bytes) { row = { ...current(), status: 'downloading', received: bytes, bytesPerSec: 4_700_000 } },
    fail(reason) { row = { ...current(), status: 'error', error: reason, bytesPerSec: 0 } },
    finish() {
      row = { ...current(), status: 'done', received: REPO_FILE.sizeBytes, bytesPerSec: 0, finishedAt: '2026-07-24T10:00:09.000Z' }
    },
  }
}

function newRow(status: DownloadRecord['status'], received: number): DownloadRecord {
  return {
    id: DOWNLOAD_ID,
    name: REPO_FILE.name,
    repo: REPO,
    url: REPO_FILE.url,
    dest: `/models/${REPO}/${REPO_FILE.name}`,
    total: REPO_FILE.sizeBytes,
    received,
    status,
    error: null,
    bytesPerSec: 0,
    sha256: REPO_FILE.sha256,
    createdAt: '2026-07-24T10:00:00.000Z',
  }
}
