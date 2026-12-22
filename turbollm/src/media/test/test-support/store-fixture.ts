// The chat fixture of the media store checks (checks.md, Harness): chats whose messages reference media, built only
// through chat writes. Messages that reference media come from the test-only reference hook (MGEN-C-115, through
// references.ts); media come from a job whose origin is such a message or from a registration under it; forks, edits
// and deletes go through the daemon's real chat routes. Routine-run conversations are built as chat/retention.test.ts
// builds them (no chat model fixture runs here), with each run's media registered under its own reply message.
//
// It also holds the storage probe (the media files under `<data>/media`, plan section 4), the two sweeps run on
// demand (the retention sweep, and the attachment janitor with the media sweep step of plan section 3), and the
// catalogue of what the test expects each item's referencing chats to be, which the listing judge reads.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { AttachmentJanitor, type AttachmentJanitorDeps } from '../../../chat/attachment-janitor'
import type { ConversationStore } from '../../../chat/db'
import { RetentionSweeper } from '../../../chat/retention'
import type { SqlDb } from '../../../chat/store/sqlite-adapter'
import type { CallResult, MediaRecord, SubmitBody } from './contract-client'
import type { EventLog } from './event-log'
import type { MediaDaemon } from './media-daemon'
import { type ReferenceHook, referenceHook } from './references'
import type { JudgedItem, Listing, ListingFilter } from './store-judge'
import { fixtureBytes } from './vectors'

const ROUTE_DEADLINE_MS = 30_000
const DAY_MS = 86_400_000
/** The smallest runs-kept value the retention setting allows (config-bounds.ts), called N in checks.md. */
export const RUNS_KEPT = 10

export interface MediaFile {
  bytes: Uint8Array
  filename: string
  declaredType: string
}

export interface ChatMessageRef {
  conversation: string
  message: string
}

/** The chat writes a store check makes, each through the daemon's own route or the reference hook. */
export class ChatFixture {
  private hook: ReferenceHook | null = null

  constructor(
    readonly daemon: MediaDaemon,
    private readonly criterion: string,
  ) {}

  /** A new ordinary chat, through the create route. */
  async chat(title: string): Promise<string> {
    const created = await this.route('POST', '/api/v1/conversations', { title })
    assert.equal(created.status, 201, `${this.criterion}: creating chat ${title} answered ${created.status}`)
    return (created.body as { id: string }).id
  }

  /** A user question with no media (no chat route adds one without running a model turn). */
  question(conversationId: string, text: string): string {
    return this.daemon.deps.db.addMessage(conversationId, 'user', text).id
  }

  /** A plain assistant reply with no media, to be the origin of a job or a registration. */
  answer(conversationId: string): ChatMessageRef {
    return { conversation: conversationId, message: this.daemon.deps.db.addMessage(conversationId, 'assistant', 'here it is').id }
  }

  /** A reply written by the reference hook that references `mediaIds` and `jobIds` (none by default). */
  async reply(conversationId: string, refs: { mediaIds?: string[]; jobIds?: string[] } = {}): Promise<ChatMessageRef> {
    const hook = await this.referenceHook()
    const { messageId } = hook.addReferencingMessage(this.daemon.deps, { conversationId, ...refs })
    return { conversation: conversationId, message: messageId }
  }

  /** An edit-style copy of `messageId` with its references, written by the reference hook. */
  async copy(conversationId: string, messageId: string): Promise<ChatMessageRef> {
    const hook = await this.referenceHook()
    const copied = hook.copyReferencingMessage(this.daemon.deps, { conversationId, messageId })
    return { conversation: conversationId, message: copied.messageId }
  }

  /** Registers `file` under the chat message `origin` (MGEN-C-055) and answers its record. */
  async registerUnder(origin: ChatMessageRef, file: MediaFile, details: { prompt?: string; mode?: string } = {}): Promise<MediaRecord> {
    const answer = await this.daemon.client.register(file, { origin: { kind: 'chat', ...origin }, ...details })
    return storedRecord(answer, `${this.criterion}: registering ${file.filename}`)
  }

  /** Submits `body` and answers the job ID and its media item IDs once its end event arrived on `events`. */
  async generate(events: EventLog, body: SubmitBody): Promise<{ jobId: string; mediaIds: string[] }> {
    const submitted = await this.daemon.client.submit(body)
    assert.equal(submitted.status < 300, true, `${this.criterion}: submit answered ${submitted.status} ${JSON.stringify(submitted.body)}`)
    await events.waitForEnd(submitted.body.id)
    const status = await this.daemon.client.status(submitted.body.id)
    assert.equal(status.body.state, 'done', `${this.criterion}: job ${submitted.body.id} ended ${status.body.state}`)
    return { jobId: submitted.body.id, mediaIds: [...status.body.media_ids] }
  }

  /** Fork from here (POST /fork) of `conversationId` at `messageId`; answers the fork's ID. */
  async fork(conversationId: string, messageId: string): Promise<string> {
    const forked = await this.route('POST', `/api/v1/conversations/${conversationId}/fork`, { messageId })
    assert.equal(forked.status, 201, `${this.criterion}: fork answered ${forked.status} ${JSON.stringify(forked.body)}`)
    return (forked.body as { id: string }).id
  }

  /** The message edit route on a user question: the question and everything after it move to a branch not shown. */
  async editQuestion(conversationId: string, messageId: string, content: string): Promise<void> {
    const edited = await this.route('PUT', `/api/v1/conversations/${conversationId}/messages/${messageId}`, { content })
    assert.equal(edited.status, 200, `${this.criterion}: editing ${messageId} answered ${edited.status}`)
  }

  async deleteChat(conversationId: string): Promise<void> {
    const deleted = await this.route('DELETE', `/api/v1/conversations/${conversationId}`)
    assert.equal(deleted.status, 200, `${this.criterion}: deleting chat ${conversationId} answered ${deleted.status}`)
  }

  async deleteMessage(ref: ChatMessageRef): Promise<void> {
    const deleted = await this.route('DELETE', `/api/v1/conversations/${ref.conversation}/messages/${ref.message}`)
    assert.equal(deleted.status, 200, `${this.criterion}: deleting message ${ref.message} answered ${deleted.status}`)
  }

  /** The chat as GET /api/v1/conversations/:id answers it (status and body). */
  readChat(conversationId: string): Promise<{ status: number; body: unknown }> {
    return this.route('GET', `/api/v1/conversations/${conversationId}`)
  }

  private async referenceHook(): Promise<ReferenceHook> {
    this.hook ??= await referenceHook(this.criterion)
    return this.hook
  }

  private async route(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const init: RequestInit = { method, signal: AbortSignal.timeout(ROUTE_DEADLINE_MS) }
    if (body !== undefined) {
      init.body = JSON.stringify(body)
      init.headers = { 'content-type': 'application/json' }
    }
    const res = await fetch(`${this.daemon.origin}${path}`, init)
    const text = await res.text()
    return { status: res.status, body: text ? (JSON.parse(text) as unknown) : null }
  }
}

/** The record of a successful store call, or a failure naming `what` and the answer. */
export function storedRecord(answer: CallResult<MediaRecord>, what: string): MediaRecord {
  assert.ok(answer.status >= 200 && answer.status < 300, `${what} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  assert.equal(typeof answer.body.id, 'string', `${what}: the answer names no media item ID`)
  return answer.body
}

/** What the test expects of every item it made: its record and the chats whose messages reference it. */
export class MediaCatalogue {
  private readonly items = new Map<string, JudgedItem>()

  add(record: MediaRecord, chats: string[]): void {
    this.items.set(record.id, {
      id: record.id,
      created_ms: record.created_at,
      type: record.media_type.startsWith('video') ? 'video' : 'image',
      origin: JSON.stringify(record.origin),
      chats: [...chats],
    })
  }

  referencedFrom(id: string, chat: string): void {
    this.item(id).chats?.push(chat)
  }

  /** A chat is gone: none of its messages references anything any more. */
  forgetChat(chat: string): void {
    for (const item of this.items.values()) item.chats = (item.chats ?? []).filter((c) => c !== chat)
  }

  markDeleted(id: string): void {
    this.item(id).deleted = true
  }

  listing(filter: ListingFilter, pages: string[][]): Listing {
    return { items: [...this.items.values()], filter, pages }
  }

  private item(id: string): JudgedItem {
    const item = this.items.get(id)
    assert.ok(item, `the catalogue holds no item ${id}`)
    return item
  }
}

/** The private media storage of a daemon (plan section 4: `<data>/media/<mediaId>`, partial files in `.tmp`). */
export function mediaDir(daemon: MediaDaemon): string {
  return join(daemon.dataDir, 'media')
}

/** Folders under the media storage that hold no media file: the partial files, and the workflow records
 *  media-generation/workflows keeps under `<data>/media/workflows/` (its plan, section 4). */
const NOT_MEDIA_FILES = new Set(['.tmp', 'workflows'])

/** The final media files, by name. */
export function storedFiles(daemon: MediaDaemon): string[] {
  const dir = mediaDir(daemon)
  return existsSync(dir) ? readdirSync(dir).filter((name) => !NOT_MEDIA_FILES.has(name)).sort() : []
}

/** The partial and temporary files. */
export function tempFiles(daemon: MediaDaemon): string[] {
  const dir = join(mediaDir(daemon), '.tmp')
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

/** SHA-256 of a small stored media file, or null when it is not on disk. */
export function storedFileHash(daemon: MediaDaemon, mediaId: string): string | null {
  const path = join(mediaDir(daemon), mediaId)
  return existsSync(path) ? sha256(readFileSync(path)) : null
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Runs the existing orphan sweep (AttachmentJanitor.run) with the media sweep step of plan section 3, fed from the
 *  daemon's media store, at grace period `graceMs`. */
export async function runOrphanSweep(daemon: MediaDaemon, graceMs: number): Promise<void> {
  const media = (daemon.deps as unknown as { media?: { store?: { sweepOrphans?: unknown } } }).media
  assert.equal(typeof media?.store?.sweepOrphans, 'function', 'the media store has no orphan sweep step (deps.media.store.sweepOrphans, plan section 3)')
  const deps = { db: daemon.deps.db, log: () => undefined, graceMs, media: media?.store }
  await new AttachmentJanitor(deps as unknown as AttachmentJanitorDeps).run()
}

/** Runs the existing retention sweep once, as the daemon would (`run: retention_sweep`). */
export async function runRetentionSweep(daemon: MediaDaemon): Promise<void> {
  const sweeper = new RetentionSweeper({ db: daemon.deps.db, settings: () => daemon.deps.store.snapshot().retention, log: () => undefined })
  const summary = await sweeper.sweep()
  assert.ok(summary, 'the retention sweep did not run (off, or failed)')
}

/** Sets the runs-kept setting to its smallest allowed value, N. */
export function keepFewestRoutineRuns(daemon: MediaDaemon): void {
  daemon.deps.store.update((c) => {
    c.retention.enabled = true
    c.retention.routineRunsKept = RUNS_KEPT
  })
}

/** A routine with `count` finished chat runs a second apart, oldest first, ten days ago; each run's conversation holds
 *  the prompt and the reply the run wrote while it ran (chat/retention.test.ts's fixture). */
export function routineRuns(daemon: MediaDaemon, count: number): ChatMessageRef[] {
  const store = daemon.deps.db
  const routine = store.createRoutine({ flavor: 'chat', prompt: 'x', scheduleDisplay: 'd', scheduleRule: { kind: 'interval', everyMs: 1000 }, modelKey: 'm' })
  const start = Date.now() - 10 * DAY_MS
  const replies: ChatMessageRef[] = []
  for (let i = 0; i < count; i++) {
    const run = store.createRoutineRun({ routineId: routine.id, configSnapshot: '{}' })
    const startedAt = start + i * 1000
    rawDb(store)
      .prepare(`UPDATE routine_runs SET started_at = ?, ended_at = ?, status = 'ok' WHERE id = ?`)
      .run(new Date(startedAt).toISOString(), new Date(startedAt + 500).toISOString(), run.id)
    const conversation = store.createConversation({ kind: 'agent', modelKey: 'm' })
    messageAt(store, conversation.id, 'user', startedAt)
    const reply = messageAt(store, conversation.id, 'assistant', startedAt + 100)
    store.updateRoutineRun(run.id, { conversationId: conversation.id })
    replies.push({ conversation: conversation.id, message: reply })
  }
  return replies
}

/** Moves a chat and all of its messages to `at`, as if written then (the checks' test clock at boot). */
export function ageChat(daemon: MediaDaemon, conversationId: string, at: Date): void {
  const db = rawDb(daemon.deps.db)
  db.prepare('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?').run(at.toISOString(), at.toISOString(), conversationId)
  db.prepare('UPDATE messages SET created_at = ? WHERE conv_id = ?').run(at.toISOString(), conversationId)
}

function messageAt(store: ConversationStore, conversationId: string, role: 'user' | 'assistant', at: number): string {
  const message = store.addMessage(conversationId, role, `${role} at ${at}`)
  rawDb(store).prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(new Date(at).toISOString(), message.id)
  return message.id
}

function rawDb(store: ConversationStore): SqlDb {
  return (store as unknown as { db: SqlDb }).db
}

/** `fixtures/input-4x4.png` grown to exactly `totalBytes` with a private ancillary chunk before IEND (still valid). */
export function paddedPng(totalBytes: number, name = 'padded.png'): MediaFile {
  const png = fixtureBytes('input-4x4.png')
  const iend = png.length - 12
  const dataLength = totalBytes - png.length - 12
  assert.ok(dataLength >= 0, `a PNG cannot be padded to ${totalBytes} bytes`)
  const typeAndData = Buffer.alloc(4 + dataLength)
  typeAndData.write('pdAt', 0, 'latin1')
  const chunk = Buffer.alloc(12 + dataLength)
  chunk.writeUInt32BE(dataLength, 0)
  typeAndData.copy(chunk, 4)
  chunk.writeUInt32BE(crc32(typeAndData), 8 + dataLength)
  return { bytes: Buffer.concat([png.subarray(0, iend), chunk, png.subarray(iend)]), filename: name, declaredType: 'image/png' }
}

/** The MP4 header of the size-limit files (fixtures/manifest.json) padded with zero bytes to `totalBytes`. */
export function paddedMp4(totalBytes: number, name = 'padded.mp4'): MediaFile {
  const head = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex')
  const bytes = Buffer.alloc(totalBytes)
  head.copy(bytes)
  return { bytes, filename: name, declaredType: 'video/mp4' }
}

/** A committed fixture file as a registration file. */
export function fixtureFile(name: string, declaredType = 'image/png'): MediaFile {
  return { bytes: fixtureBytes(name), filename: name, declaredType }
}
