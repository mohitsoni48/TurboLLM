// checks.md contract:mgap-video-delete on the api-daemon: `DELETE /v1/videos/{id}` cancels a pending video, deletes a
// completed one's media, answers `{id, object: video.deleted, deleted: true}`, and a second delete answers 404 and
// changes nothing (MGAP-C-044.1 to .4, MGAP-C-106). Order of the method: D completes first, then R renders held with
// job N queued behind it, then Q is queued behind N.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mediaStorageFiles } from '../../test/test-support/progress-storage'
import { type ApiAnswer, type ApiWorld, assertRefused, bootApiWorld, HELD, jobFootprint, jobStatus, until } from './test-support/jobs-api'

async function create(world: ApiWorld, prompt: string): Promise<string> {
  const created = await world.loopback.json('POST', '/v1/videos', { prompt }).answer
  assert.equal(created.status, 200, `create ${prompt} answered ${created.status} ${created.text.slice(0, 300)}`)
  return String(created.body.id)
}

function assertDeleted(answer: ApiAnswer, id: string, what: string): void {
  assert.equal(answer.status, 200, `${what} answered ${answer.status} ${answer.text.slice(0, 300)}`)
  assert.deepEqual(answer.body, { id, object: 'video.deleted', deleted: true }, what)
}

test('MGAP-C-044.1 MGAP-C-044.2 MGAP-C-044.3 MGAP-C-044.4 delete cancels a queued video, interrupts a rendering one, removes a completed one, and a second delete answers 404', async (t) => {
  const world = await bootApiWorld(t, { scripts: [{}, HELD, HELD] })
  const d = await create(world, 'D completed')
  await world.events.waitForEnd(d)
  const dMedia = (await jobStatus(world, d)).record.media_ids
  assert.equal(dMedia.length, 1, 'D stored its video')
  const r = await create(world, 'R rendering')
  await until(() => world.backend.accepted.some((a) => a.job.id === r), 'R renders')
  const nJob = await world.daemon.client.submit({ mode: 'text_to_image', prompt: 'N', origin: { kind: 'chat', conversation: 'c', message: 'n' } })
  const n = nJob.body.id
  const q = await create(world, 'Q queued')

  assertDeleted(await world.loopback.delete(`/v1/videos/${q}`), q, 'delete Q')
  await until(async () => (await jobStatus(world, q)).state === 'cancelled', 'Q ends cancelled')
  assert.ok(!(await jobFootprint(world)).queued.includes(q), 'Q left the queue (MGAP-C-044.1)')

  assertDeleted(await world.loopback.delete(`/v1/videos/${r}`), r, 'delete R')
  await until(() => world.backend.interrupts.includes(r), 'R is interrupted')
  await until(() => world.backend.accepted.some((a) => a.job.id === n), 'N starts next (MGAP-C-044.2)')
  assert.equal(world.backend.interrupts.filter((id) => id === r).length, 1, 'one interrupt for R')

  const filesBeforeD = mediaStorageFiles(world.daemon.dataDir).length
  assertDeleted(await world.loopback.delete(`/v1/videos/${d}`), d, 'delete D')
  const listing = (await world.daemon.client.list()).body.items.map((item) => item.id)
  assert.ok(!listing.includes(dMedia[0]), "D's media item is gone from the media list (MGAP-C-044.3)")
  assert.equal(mediaStorageFiles(world.daemon.dataDir).length, filesBeforeD - 1, "D's stored file is gone")
  const apiList = (await world.loopback.get('/v1/videos')).body.data as { id: string }[]
  assert.ok(!apiList.some((v) => v.id === d), 'D is no longer listed')
  for (const id of [q, r, d]) {
    assertRefused(await world.loopback.get(`/v1/videos/${id}/content`), { status: 404, code: 'not_found' }, `content of deleted ${id}`)
    assertRefused(await world.loopback.get(`/v1/videos/${id}`), { status: 404, code: 'not_found' }, `retrieve of deleted ${id}`)
  }

  const before = { jobs: await jobFootprint(world), media: (await world.daemon.client.list()).body.items.length, files: mediaStorageFiles(world.daemon.dataDir) }
  assertRefused(await world.loopback.delete(`/v1/videos/${d}`), { status: 404, code: 'not_found' }, 'the second delete of D (MGAP-C-044.4)')
  const after = { jobs: await jobFootprint(world), media: (await world.daemon.client.list()).body.items.length, files: mediaStorageFiles(world.daemon.dataDir) }
  assert.deepEqual(after, before, 'the second delete changed nothing')
  world.backend.release(n)
})
