// The API side of the media-store-integrity checks: media-generation/api's api-daemon (test-backend as the media
// backend, the http client as loopback, an ungranted key or a remote-access credential), with the fault injector and
// the chat fixture added, and the completed video most methods start from ("an API video V created by an ungranted
// key and completed, comfy-stub outputting video-with-metadata.mp4; its media item M").
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { type ApiAnswer, type ApiClient, type ApiWorld, type ApiWorldOptions, bootApiWorld } from '../../../api/test/test-support/jobs-api'
import { ChatFixture } from '../../test-support/store-fixture'
import type { RenderScript } from '../../test-support/test-backend'
import { backendOutput, FIXTURE_FILES } from './msti-fixtures'
import { StoreFaults } from './store-faults'

export const LIGHTHOUSE = 'a lighthouse at dusk'

export interface ApiStoreWorld extends ApiWorld {
  faults: StoreFaults
  fixture: ChatFixture
}

export async function bootApiStoreWorld(t: TestContext, criterion: string, opts: ApiWorldOptions = {}): Promise<ApiStoreWorld> {
  const world = await bootApiWorld(t, opts)
  return { ...world, faults: StoreFaults.install(t, world.daemon), fixture: new ChatFixture(world.daemon, criterion) }
}

/** The render of a video whose output is `video-with-metadata.mp4` (16707 bytes). */
export function apiVideoScript(): Partial<RenderScript> {
  return { outputs: [backendOutput(FIXTURE_FILES.apiVideo())] }
}

/** The render of a video whose output is `video-small.webm` (4096 bytes, stored as video/webm). */
export function webmVideoScript(): Partial<RenderScript> {
  return { outputs: [backendOutput(FIXTURE_FILES.videoSmall())] }
}

export interface CompletedVideo {
  videoId: string
  mediaId: string
}

/** Creates a video as `client`, rendered by `script`, and waits until it completed; answers its ID and media item. */
export async function completedVideo(world: ApiWorld, client: ApiClient, script = apiVideoScript(), prompt = LIGHTHOUSE): Promise<CompletedVideo> {
  const videoId = await createdVideo(world, client, script, prompt)
  await world.events.waitForEnd(videoId, 30_000)
  const status = await world.daemon.client.status(videoId)
  assert.equal(status.body.state, 'done', `video ${videoId} ended ${status.body.state}`)
  assert.equal(status.body.media_ids.length, 1, `video ${videoId} stored one item`)
  return { videoId, mediaId: status.body.media_ids[0] }
}

/** Creates a video as `client`, rendered by `script`; answers its ID without waiting. */
export async function createdVideo(world: ApiWorld, client: ApiClient, script: Partial<RenderScript>, prompt = LIGHTHOUSE): Promise<string> {
  world.backend.next(script)
  const created = await client.json('POST', '/v1/videos', { prompt }).answer
  assert.equal(created.status, 200, `create ${prompt} answered ${created.status} ${created.text.slice(0, 300)}`)
  return String(created.body.id)
}

/** Fails unless `answer` is the delete answer of MGAP-C-044: 200 with exactly `{ id, object: "video.deleted", deleted: true }`. */
export function assertVideoDeleted(answer: ApiAnswer, videoId: string, what: string): void {
  assert.equal(answer.status, 200, `${what} answered ${answer.status} ${answer.text.slice(0, 300)}`)
  assert.deepEqual(answer.body, { id: videoId, object: 'video.deleted', deleted: true }, `${what}: the delete body`)
}
