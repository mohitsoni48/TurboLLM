// One booted daemon for a gallery check (checks.md, Harness: gallery seeder, seed chats, fork and branch seeding): the
// test backend, an owner subscriber on the event channel, the parent's chat fixture, and the gallery client as the
// owner. Items are seeded through the parent's Media register under a chosen chat message or API request, with the
// created time given (`details.created_at`, SF-3 accepted) so created-time order equals seeding order. Stopped by the
// test's own `after` hook.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import type { CallResult, MediaRecord } from '../../../test/test-support/contract-client'
import type { EventLog } from '../../../test/test-support/event-log'
import { bootMediaDaemon, type MediaBootOptions, type MediaDaemon } from '../../../test/test-support/media-daemon'
import { ChatFixture, type ChatMessageRef, fixtureFile, type MediaFile, paddedMp4, paddedPng } from '../../../test/test-support/store-fixture'
import { TestBackend } from '../../../test/test-support/test-backend'
import { GalleryClient } from './gallery-client'

/** The seed chats of checks.md: chat A "Fox studies" and chat B "Trip ideas". */
export const SEED_TITLES = { A: 'Fox studies', B: 'Trip ideas' } as const

export interface SeedDetails {
  mode?: string
  prompt?: string
  /** Epoch milliseconds (SF-3: Media register takes `details.created_at`). */
  createdAt?: number
  requestKey?: string
}

export interface SeededItem {
  record: MediaRecord
  /** The chat message the item was registered under (none for an API item). */
  message: ChatMessageRef | null
}

export interface GalleryWorld {
  backend: TestBackend
  daemon: MediaDaemon
  events: EventLog
  fixture: ChatFixture
  gallery: GalleryClient
  chat(title: string): Promise<string>
  /** Registers `file` under a new assistant message of `conversationId`. */
  itemInChat(conversationId: string, file: MediaFile, details?: SeedDetails): Promise<SeededItem>
  /** Registers `file` under `message` (an existing assistant message). */
  itemOnMessage(message: ChatMessageRef, file: MediaFile, details?: SeedDetails): Promise<SeededItem>
  /** Registers `file` from the API (origin `api`), so it has no chat. */
  apiItem(file: MediaFile, details?: SeedDetails): Promise<SeededItem>
  /** Waits for the `media.added` notice of `mediaId` on the owner subscriber. */
  added(mediaId: string): Promise<void>
}

/** A small image item's file: the parent's 4x4 PNG, or one padded to `bytes`. */
export function smallImage(bytes?: number): MediaFile {
  return bytes ? paddedPng(bytes) : fixtureFile('input-4x4.png')
}

/** A small video item's file: the parent's MP4 header padded with zeros. */
export function smallVideo(bytes = 4096): MediaFile {
  return paddedMp4(bytes)
}

export async function bootGalleryWorld(t: TestContext, criterion: string, opts: Omit<MediaBootOptions, 'backends'> = {}): Promise<GalleryWorld> {
  const backend = new TestBackend()
  const daemon = await bootMediaDaemon({ ...opts, backends: { test: backend } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  await events.opened
  const fixture = new ChatFixture(daemon, criterion)
  const register = async (origin: Record<string, unknown>, file: MediaFile, details: SeedDetails = {}): Promise<MediaRecord> => {
    const answer = await daemon.client.register(file, registration(origin, details))
    return seededRecord(answer, `${criterion}: registering ${file.filename}`)
  }
  const world: GalleryWorld = {
    backend,
    daemon,
    events,
    fixture,
    gallery: GalleryClient.owner(daemon.origin),
    chat: (title) => fixture.chat(title),
    async itemInChat(conversationId, file, details) {
      const message = fixture.answer(conversationId)
      return world.itemOnMessage(message, file, details)
    },
    async itemOnMessage(message, file, details) {
      return { record: await register({ kind: 'chat', ...message }, file, details), message }
    },
    async apiItem(file, details) {
      return { record: await register({ kind: 'api', request: `seed-${randomUUID()}` }, file, details), message: null }
    },
    async added(mediaId) {
      await events.waitFor((e) => e.event === 'media.added' && e.data.id === mediaId, `media.added for ${mediaId}`)
    },
  }
  return world
}

/** Media register's details, with the created time as SF-3 names it (`created_at`, epoch milliseconds). */
export function registration(origin: Record<string, unknown>, details: SeedDetails = {}): Record<string, unknown> & { origin: Record<string, unknown> } {
  return {
    origin,
    ...(details.mode ? { mode: details.mode } : {}),
    ...(details.prompt !== undefined ? { prompt: details.prompt } : {}),
    ...(details.createdAt !== undefined ? { created_at: details.createdAt } : {}),
    ...(details.requestKey ? { request_key: details.requestKey } : {}),
  }
}

export function seededRecord(answer: CallResult<MediaRecord>, what: string): MediaRecord {
  assert.ok(answer.status >= 200 && answer.status < 300, `${what} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  assert.equal(typeof answer.body.id, 'string', `${what}: the answer names no media item ID`)
  return answer.body
}

/** Epoch milliseconds of an ISO time, for seeding created times from the vectors. */
export function at(iso: string): number {
  return Date.parse(iso)
}
