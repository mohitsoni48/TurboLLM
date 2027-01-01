// What the media-store-integrity browser checks do to the daemon besides driving the page: make a chat, send a forced
// generation into it the way the composer sends `/image` and `/video` (POST of the chat's messages with `output`),
// wait until the part's media items are stored, delete an item as the owner, and read media storage through the
// storage probe. Everything goes through the daemon's public routes on its own origin, or the storage probe.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { hasStoredFile, storedFileSha256 } from '../../../../src/media/test/integrity/test-support/store-probe'

const CALL_DEADLINE_MS = 30_000
const JOB_DEADLINE_MS = 90_000
const POLL_MS = 100
const PARENT_FIXTURES = fileURLToPath(new URL('../../../../../specs/media-generation/validation/fixtures/', import.meta.url))

export function daemonOrigin(): string {
  const origin = process.env.MSTI_DAEMON_ORIGIN
  if (!origin) throw new Error('MSTI_DAEMON_ORIGIN is unset: run with playwright.msti.config.ts')
  return origin
}

function dataDir(): string {
  const dir = process.env.MSTI_DATA_DIR
  if (!dir) throw new Error('MSTI_DATA_DIR is unset: run with playwright.msti.config.ts')
  return dir
}

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${daemonOrigin()}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(CALL_DEADLINE_MS),
  })
  const text = await res.text()
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} }
}

/** Makes a chat titled `title`; answers its ID. */
export async function newChat(title: string): Promise<string> {
  const made = await call('POST', '/api/v1/conversations', { title })
  if (made.status >= 300) throw new Error(`making chat ${title} answered ${made.status} ${JSON.stringify(made.body)}`)
  return String(made.body.id)
}

interface StoredPart {
  lastState: string
  mediaItems: { id: string; type: string }[]
}

/** Sends `/<output> <prompt>` into `chatId` as a forced send and waits until its part ended done; answers its items. */
export async function generate(chatId: string, output: 'image' | 'video', prompt: string): Promise<string[]> {
  const res = await fetch(`${daemonOrigin()}/api/v1/conversations/${encodeURIComponent(chatId)}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: prompt, output, requestKey: randomUUID() }),
    signal: AbortSignal.timeout(JOB_DEADLINE_MS),
  })
  if (!res.ok) throw new Error(`the forced send of /${output} ${prompt} answered ${res.status} ${await res.text()}`)
  await res.body?.cancel()
  const deadline = Date.now() + JOB_DEADLINE_MS
  while (Date.now() < deadline) {
    const parts = await generationParts(chatId)
    const ended = parts.at(-1)
    if (ended && ended.lastState === 'done' && ended.mediaItems.length > 0) return ended.mediaItems.map((item) => item.id)
    if (ended && ['failed', 'cancelled', 'interrupted'].includes(ended.lastState)) throw new Error(`/${output} ${prompt} ended ${ended.lastState}`)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  throw new Error(`/${output} ${prompt} did not end done within ${JOB_DEADLINE_MS} ms`)
}

async function generationParts(chatId: string): Promise<StoredPart[]> {
  const read = await call('GET', `/api/v1/conversations/${encodeURIComponent(chatId)}`)
  const messages = (read.body.messages ?? []) as { generationParts?: StoredPart[] }[]
  return messages.flatMap((message) => message.generationParts ?? [])
}

/** Deletes `mediaId` as the owner through the parent's media delete. */
export async function deleteMedia(mediaId: string): Promise<void> {
  const answer = await call('DELETE', `/api/v1/media/${encodeURIComponent(mediaId)}`)
  if (answer.status !== 200) throw new Error(`deleting ${mediaId} answered ${answer.status} ${JSON.stringify(answer.body)}`)
}

/** Whether a media item reads as deleted through the parent's media read. */
export async function readsDeleted(mediaId: string): Promise<boolean> {
  return (await call('GET', `/api/v1/media/${encodeURIComponent(mediaId)}`)).body.deleted === true
}

/** The storage probe: whether `mediaId` has its file in media storage, and its SHA-256. */
export function storedFile(mediaId: string): { present: boolean; sha256: string | null } {
  return { present: hasStoredFile(dataDir(), mediaId), sha256: storedFileSha256(dataDir(), mediaId) }
}

export function parentFixtureSha256(name: string): string {
  return sha256(readFileSync(`${PARENT_FIXTURES}${name}`))
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}
