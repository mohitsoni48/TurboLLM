// checks.md contract:mgap-video-visibility on the api-daemon: an unknown ID, a chat job's ID and another remote
// credential's video all answer the same 404 not_found; an ungranted key sees every API video (MGAP-C-046.1 to .4,
// MGAP-C-105, MGAP-C-108). Remote credentials A and B arrive on the remote-access ingress.
import assert from 'node:assert/strict'
import test from 'node:test'
import { type ApiAnswer, assertRefused, bootApiWorld, errorOf, filled, HELD, jobStatus, until } from './test-support/jobs-api'

/** The shape of a not_found body, with the ID taken out of the message. */
function notFoundShape(answer: ApiAnswer, id: string) {
  const error = errorOf(answer)
  return { status: answer.status, keys: Object.keys(answer.body.error as object).sort(), type: error.type, code: error.code, message: String(error.message).replace(id, '<id>') }
}

test('MGAP-C-046.1 MGAP-C-046.2 MGAP-C-046.3 MGAP-C-046.4 unknown, chat and other-credential IDs answer one 404 not_found; an ungranted key reads the video', async (t) => {
  const world = await bootApiWorld(t, { scripts: [{}, HELD] })
  const chatJob = await world.daemon.client.submit({ mode: 'text_to_video', prompt: 'from chat', origin: { kind: 'chat', conversation: 'c', message: 'm' } })
  await world.events.waitForEnd(chatJob.body.id)
  const a = world.remote(['media:generate'])
  const b = world.remote(['media:generate'])
  const created = await a.client.json('POST', '/v1/videos', { prompt: 'waves' }).answer
  assert.equal(created.status, 200, `A's create answered ${created.status} ${created.text.slice(0, 300)}`)
  const va = String(created.body.id)
  await until(() => world.backend.accepted.some((job) => job.job.id === va), 'VA renders')

  const unknown = await world.loopback.get('/v1/videos/job_does_not_exist')
  assertRefused(unknown, { status: 404, code: 'not_found', type: 'invalid_request_error' }, 'unknown ID')
  assert.equal(errorOf(unknown).message, filled('mgap.error.not_found', { id: 'job_does_not_exist' }))

  const chatRead = await world.loopback.get(`/v1/videos/${chatJob.body.id}`)
  assert.deepEqual(notFoundShape(chatRead, chatJob.body.id), notFoundShape(unknown, 'job_does_not_exist'), 'a chat job reads as unknown (MGAP-C-046.2)')

  const bRead = await b.client.get(`/v1/videos/${va}`)
  const bDelete = await b.client.delete(`/v1/videos/${va}`)
  for (const [what, answer] of [['read', bRead], ['delete', bDelete]] as const) {
    assert.deepEqual(notFoundShape(answer, va), notFoundShape(unknown, 'job_does_not_exist'), `B's ${what} of VA reads as unknown`)
  }
  const bList = (await b.client.get('/v1/videos')).body.data as { id: string }[]
  assert.ok(!bList.some((v) => v.id === va), "B's list omits VA")

  const owner = await world.ungranted().client.get(`/v1/videos/${va}`)
  assert.equal(owner.status, 200, `the ungranted key's read answered ${owner.status} ${owner.text.slice(0, 300)}`)
  assert.equal(owner.body.id, va)

  world.backend.release(va)
  await world.events.waitForEnd(va)
  assert.equal((await jobStatus(world, va)).state, 'done', 'VA kept rendering to done after B was refused')
})
