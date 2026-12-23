// Characterisation suite of media-store-integrity (MSTI-C-001.1, MSTI-C-107): today's outcomes of the API's video
// delete and visibility (MGAP-C-044, MGAP-C-046), of the parent media read by a remote credential (MSTI-C-006.4) and of
// a credential without `media:generate` (MSTI-C-006.5), through the API routes, the parent's media routes and the
// remote-access ingress only. When the stored file of a deleted video goes is not pinned: MSTI-C-003 changes it.
//
// base: 4b04a399 (see msti-char-suite.ts for pinned)
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/characterisation/msti-char-api.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type ApiAnswer, type ApiClient, assertRefused, bootApiWorld, errorOf, HELD, jobFootprint, jobStatus, until } from '../../api/test/test-support/jobs-api'
import { FIXTURE_FILES } from '../integrity/test-support/msti-fixtures'
import { assertVideoDeleted, completedVideo, createdVideo, LIGHTHOUSE } from '../integrity/test-support/msti-api'

const LONG = { timeout: 120_000 }
const UNKNOWN_VIDEO = '00000000-0000-4000-8000-000000000000'

/** A refusal's status and error fields with the named ID taken out of the message. */
function refusalShape(answer: ApiAnswer, id: string) {
  const error = errorOf(answer)
  return { status: answer.status, keys: Object.keys((answer.body.error ?? {}) as object).sort(), type: error.type, code: error.code, message: String(error.message).replace(id, '<id>') }
}

async function listedVideoIds(client: ApiClient): Promise<string[]> {
  return ((await client.get('/v1/videos?limit=100')).body.data as { id: string }[]).map((video) => video.id)
}

test('MGAP-C-044.1 MGAP-C-044.2 MGAP-C-044.3 MGAP-C-044.4 characterisation deleting a queued video cancels it, a rendering one is interrupted and the next job starts, a completed one leaves every listing, and a second delete answers 404 and changes nothing', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const done = await completedVideo(world, world.loopback)
  const rendering = await createdVideo(world, world.loopback, HELD, 'R rendering')
  await until(() => world.backend.accepted.some((a) => a.job.id === rendering), 'R renders')
  world.backend.next(HELD)
  const next = (await world.daemon.client.submit({ mode: 'text_to_image', prompt: 'N', origin: { kind: 'chat', conversation: 'c', message: 'n' } })).body.id
  const queued = await createdVideo(world, world.loopback, {}, 'Q queued')

  assertVideoDeleted(await world.loopback.delete(`/v1/videos/${queued}`), queued, 'delete Q')
  await until(async () => (await jobStatus(world, queued)).state === 'cancelled', 'MGAP-C-044.1 Q ends cancelled')
  assert.equal((await jobFootprint(world)).queued.includes(queued), false, 'MGAP-C-044.1 Q left the queue')

  assertVideoDeleted(await world.loopback.delete(`/v1/videos/${rendering}`), rendering, 'delete R')
  await until(() => world.backend.interrupts.includes(rendering), 'MGAP-C-044.2 R is interrupted')
  await until(() => world.backend.accepted.some((a) => a.job.id === next), 'MGAP-C-044.2 N starts next')

  assertVideoDeleted(await world.loopback.delete(`/v1/videos/${done.videoId}`), done.videoId, 'delete D')
  const media = (await world.daemon.client.listAllPages({})).flat()
  assert.equal(media.includes(done.mediaId), false, 'MGAP-C-044.3 D’s item left the media listing')
  assert.equal((await listedVideoIds(world.loopback)).includes(done.videoId), false, 'MGAP-C-044.3 D left the video list')
  assertRefused(await world.loopback.get(`/v1/videos/${done.videoId}/content`), { status: 404, code: 'not_found' }, 'MGAP-C-044.3 D’s content')

  const before = { jobs: await jobFootprint(world), media, videos: await listedVideoIds(world.loopback) }
  assertRefused(await world.loopback.delete(`/v1/videos/${done.videoId}`), { status: 404, code: 'not_found' }, 'MGAP-C-044.4 the second delete')
  const after = { jobs: await jobFootprint(world), media: (await world.daemon.client.listAllPages({})).flat(), videos: await listedVideoIds(world.loopback) }
  assert.deepEqual(after, before, 'MGAP-C-044.4 the second delete changed nothing')
  world.backend.release(next)
})

test('MGAP-C-046.1 MGAP-C-046.2 MGAP-C-046.3 MGAP-C-046.4 characterisation an unknown ID, a chat job’s ID and another credential’s video answer one 404 not_found on retrieve and delete, the job continues, and an ungranted key reads it', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const chatJob = (await world.daemon.client.submit({ mode: 'text_to_video', prompt: 'from chat', origin: { kind: 'chat', conversation: 'c', message: 'm' } })).body.id
  await world.events.waitForEnd(chatJob)
  const a = world.remote(['media:generate'])
  const b = world.remote(['media:generate'])
  const va = await createdVideo(world, a.client, HELD)
  await until(() => world.backend.accepted.some((job) => job.job.id === va), 'VA renders')

  const unknown = await world.loopback.get(`/v1/videos/${UNKNOWN_VIDEO}`)
  assertRefused(unknown, { status: 404, code: 'not_found' }, 'MGAP-C-046.1 an unknown ID')
  assert.deepEqual(refusalShape(await world.loopback.get(`/v1/videos/${chatJob}`), chatJob), refusalShape(unknown, UNKNOWN_VIDEO), 'MGAP-C-046.2 a chat job reads as unknown')
  assert.deepEqual(refusalShape(await b.client.get(`/v1/videos/${va}`), va), refusalShape(unknown, UNKNOWN_VIDEO), 'MGAP-C-046.3 B’s retrieve of VA')
  assert.deepEqual(refusalShape(await b.client.delete(`/v1/videos/${va}`), va), refusalShape(unknown, UNKNOWN_VIDEO), 'MGAP-C-046.3 B’s delete of VA')
  const read = await world.ungranted().client.get(`/v1/videos/${va}`)
  assert.deepEqual({ status: read.status, id: read.body.id }, { status: 200, id: va }, 'MGAP-C-046.4 the ungranted key reads VA')
  world.backend.release(va)
  await world.events.waitForEnd(va)
  assert.equal((await jobStatus(world, va)).state, 'done', 'MGAP-C-046.3 VA kept rendering to done')
})

test('MSTI-C-006.4 characterisation contract:msti-parent-read-remote a remote credential with media:generate reads another credential’s video item through the parent media read (vis-008)', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const a = world.remote(['media:generate'])
  const b = world.remote(['media:generate'])
  const va = await completedVideo(world, a.client)
  const record = await b.client.get(`/api/v1/media/${va.mediaId}`)
  assert.deepEqual({ status: record.status, id: record.body.id }, { status: 200, id: va.mediaId }, `B’s record read answered ${record.status} ${record.text.slice(0, 200)}`)
  assert.deepEqual(record.body, (await world.daemon.client.mediaRead(va.mediaId)).body, 'the same record the owner reads')
  const file = await b.client.download(`/api/v1/media/${va.mediaId}/file`)
  assert.equal(file.status, 200, `B’s file read answered ${file.status}`)
  assert.ok(file.bytes.equals(Buffer.from(FIXTURE_FILES.apiVideo().bytes)), 'B reads MA’s bytes')
})

test('MSTI-C-006.5 characterisation contract:msti-api-permission a remote credential without media:generate is refused create, retrieve, list, content and delete with 403 naming media:generate, and nothing changes', LONG, async (t) => {
  const world = await bootApiWorld(t)
  const a = world.remote(['media:generate'])
  const n = world.remote(['models:use'])
  const va = await completedVideo(world, a.client)
  const snapshot = async () => ({
    jobs: await jobFootprint(world),
    video: (await world.loopback.get(`/v1/videos/${va.videoId}`)).body,
    job: (await jobStatus(world, va.videoId)).record,
    item: (await world.daemon.client.mediaRead(va.mediaId)).body,
  })
  const before = await snapshot()
  const calls: [string, () => Promise<ApiAnswer>][] = [
    ['create', () => n.client.json('POST', '/v1/videos', { prompt: LIGHTHOUSE }).answer],
    ['retrieve', () => n.client.get(`/v1/videos/${va.videoId}`)],
    ['list', () => n.client.get('/v1/videos')],
    ['content', () => n.client.get(`/v1/videos/${va.videoId}/content`)],
    ['delete', () => n.client.delete(`/v1/videos/${va.videoId}`)],
  ]
  for (const [call, send] of calls) {
    const answer = await send()
    assert.equal(answer.status, 403, `${call} answered ${answer.status} ${answer.text.slice(0, 200)}`)
    assert.equal((answer.body.error as { capability?: string } | undefined)?.capability, 'media:generate', `${call}: the refusal names media:generate`)
  }
  assert.deepEqual(await snapshot(), before, 'no job was made, and VA, its job and its item read the same')
})
