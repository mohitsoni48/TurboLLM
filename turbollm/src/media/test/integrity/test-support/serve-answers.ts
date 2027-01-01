// The serve routes of media-store-integrity (MSTI-C-004, MSTI-C-104) as the contract checks call them, and the judge of
// one answer against a case of the `msti_serve_answer` vectors: status, every listed header (the vector's media ID
// replaced by the item's), the bytes sent, the disposition, a JSON refusal's code, and for a 416 an empty body with
// none of the case's absent headers.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { ApiClient } from '../../../api/test/test-support/jobs-api'
import { GalleryClient } from '../../../gallery/test/test-support/gallery-client'

const VECTORS = fileURLToPath(new URL('../../../../../../specs/media-store-integrity/validation/vectors/', import.meta.url))
const CALL_DEADLINE_MS = 30_000

export type ServeRoute = 'parent_file' | 'gallery_view' | 'gallery_download' | 'api_content'

export interface ServeInput {
  route: ServeRoute
  size: number
  media_id: string
  content_type: string
  item: 'live' | 'deleted'
  range: string | null
  if_range: string | null
}

export interface ServeExpect {
  status: number
  headers: Record<string, string>
  first?: number
  last?: number
  disposition?: 'inline' | 'attachment'
  code?: string
  body_length?: number
  absent_headers?: string[]
}

export interface ServeCase {
  id: string
  note: string
  input: ServeInput
  expect: ServeExpect
}

export interface ServedAnswer {
  status: number
  headers: Headers
  bytes: Buffer
}

export function serveCases(): ServeCase[] {
  return (JSON.parse(readFileSync(`${VECTORS}msti_serve_answer.json`, 'utf8')) as { cases: ServeCase[] }).cases
}

export function serveCase(id: string): ServeCase {
  const found = serveCases().find((entry) => entry.id === id)
  assert.ok(found, `msti_serve_answer has no case ${id}`)
  return found
}

/** The parent's media file read as the owner on loopback, with the case's Range. */
export async function parentFile(origin: string, mediaId: string, range: string | null): Promise<ServedAnswer> {
  const res = await fetch(`${origin}/api/v1/media/${encodeURIComponent(mediaId)}/file`, {
    headers: range ? { range } : {},
    signal: AbortSignal.timeout(CALL_DEADLINE_MS),
  })
  return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) }
}

/** A fresh gallery address of `purpose` for `mediaId`, then a GET of it with the case's Range and If-Range. */
export async function galleryTransfer(origin: string, mediaId: string, purpose: 'view' | 'download', range: string | null, ifRange: string | null): Promise<ServedAnswer> {
  const gallery = GalleryClient.owner(origin)
  const address = await gallery.address(mediaId, { purpose, tz: 'UTC' })
  assert.equal(address.status, 200, `the ${purpose} address of ${mediaId} answered ${address.status} ${JSON.stringify(address.body).slice(0, 200)}`)
  return gallery.transfer(address.body.url, requestHeaders(range, ifRange))
}

/** The API's video content of `videoId` as `client`, with the case's Range. */
export function apiContent(client: ApiClient, videoId: string, range: string | null): Promise<ServedAnswer> {
  return client.download(`/v1/videos/${encodeURIComponent(videoId)}/content`, requestHeaders(range, null))
}

function requestHeaders(range: string | null, ifRange: string | null): Record<string, string> {
  return { ...(range ? { range } : {}), ...(ifRange ? { 'if-range': ifRange } : {}) }
}

/** Fails unless `answer` is what `entry` expects for the stored file `file` under media ID `mediaId`. */
export function assertServed(answer: ServedAnswer, entry: ServeCase, file: Uint8Array, mediaId: string): void {
  const what = `${entry.id} (${entry.note})`
  const expect = entry.expect
  assert.equal(answer.status, expect.status, `${what}: status`)
  for (const [name, value] of Object.entries(expect.headers)) {
    assert.equal(answer.headers.get(name), value.replaceAll(entry.input.media_id, mediaId), `${what}: header ${name}`)
  }
  if (expect.first !== undefined && expect.last !== undefined) {
    assert.ok(answer.bytes.equals(Buffer.from(file).subarray(expect.first, expect.last + 1)), `${what}: the body is bytes ${expect.first} to ${expect.last} of the stored file (got ${answer.bytes.length} bytes)`)
  }
  if (expect.disposition) assert.match(answer.headers.get('content-disposition') ?? '', new RegExp(`^${expect.disposition}\\b`), `${what}: disposition`)
  if (expect.code) assert.equal((JSON.parse(answer.bytes.toString('utf8')) as { error?: { code?: string } }).error?.code, expect.code, `${what}: refusal code`)
  if (expect.body_length !== undefined) {
    assert.equal(answer.bytes.length, expect.body_length, `${what}: body length`)
    const length = answer.headers.get('content-length')
    assert.ok(length === null || length === '0', `${what}: content-length ${length}`)
  }
  for (const name of expect.absent_headers ?? []) assert.equal(answer.headers.get(name), null, `${what}: no ${name} header`)
}
