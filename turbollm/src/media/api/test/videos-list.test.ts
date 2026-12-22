// checks.md contract:mgap-video-list on the api-daemon: `GET /v1/videos` pages API videos newest first by an `after`
// cursor, lowers `limit` to value:mgap.videos.list.max_limit, and never lists videos made from chat (MGAP-C-043.1 to .4,
// MGAP-C-105). The media clock moves one second between creates, so every video has its own created time and the
// newest-first order is the reverse of the creation order.
import assert from 'node:assert/strict'
import test from 'node:test'
import { ManualClock } from '../../test/test-support/media-daemon'
import { type ApiWorld, bootApiWorld, MGAP_VALUES } from './test-support/jobs-api'

interface VideoPage {
  object: string
  data: { id: string; object: string }[]
  first_id: string | null
  last_id: string | null
  has_more: boolean
}

/** Fewer creates than the parent queue holds (value:mgen.queue.max_jobs, 50), so no batch meets 429 queue_full. */
const BATCH_UNDER_QUEUE_CAP = 40

/** Creates `count` API videos one after another; answers their IDs oldest first. Every `BATCH_UNDER_QUEUE_CAP`
 *  creates it waits for the batch's jobs to end, so the parent queue never fills whatever the machine's speed. */
async function createVideos(world: ApiWorld, clock: ManualClock, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let index = 0; index < count; index++) {
    if (index > 0 && index % BATCH_UNDER_QUEUE_CAP === 0) await awaitEnded(world, ids.slice(-BATCH_UNDER_QUEUE_CAP))
    clock.advance(1_000)
    const created = await world.loopback.json('POST', '/v1/videos', { prompt: `waves ${index}` }).answer
    assert.equal(created.status, 200, `create ${index} answered ${created.status} ${created.text.slice(0, 300)}`)
    ids.push(String(created.body.id))
  }
  return ids
}

async function awaitEnded(world: ApiWorld, ids: string[]): Promise<void> {
  for (const id of ids) await world.events.waitForEnd(id)
}

/** Three videos made from chat through the parent contract. */
async function chatVideos(world: ApiWorld): Promise<string[]> {
  const ids: string[] = []
  for (const message of ['m1', 'm2', 'm3']) {
    const job = await world.daemon.client.submit({ mode: 'text_to_video', prompt: `chat ${message}`, origin: { kind: 'chat', conversation: 'c', message } })
    assert.ok(job.status < 300, `the chat video answered ${job.status}`)
    ids.push(job.body.id)
  }
  return ids
}

async function page(world: ApiWorld, query = ''): Promise<VideoPage> {
  const answer = await world.loopback.get(`/v1/videos${query}`)
  assert.equal(answer.status, 200, `list ${query} answered ${answer.status} ${answer.text.slice(0, 300)}`)
  return answer.body as unknown as VideoPage
}

test('MGAP-C-043.1 MGAP-C-043.2 MGAP-C-043.4 45 videos list 20 newest first, then the next pages by after with no repeat and no gap, never a chat video', async (t) => {
  const clock = new ManualClock()
  const world = await bootApiWorld(t, { clock })
  const chat = await chatVideos(world)
  const created = await createVideos(world, clock, 45)
  const newestFirst = [...created].reverse()
  const page1 = await page(world)
  assert.equal(page1.object, 'list')
  assert.deepEqual(page1.data.map((v) => v.id), newestFirst.slice(0, MGAP_VALUES.listDefaultLimit), 'the 20 newest, newest first')
  assert.ok(page1.data.every((v) => v.object === 'video'), 'each entry is a Video object')
  assert.deepEqual({ first: page1.first_id, last: page1.last_id, more: page1.has_more }, { first: newestFirst[0], last: newestFirst[19], more: true })
  const page2 = await page(world, `?after=${page1.last_id}`)
  const page3 = await page(world, `?after=${page2.last_id}`)
  assert.deepEqual(page2.data.map((v) => v.id), newestFirst.slice(20, 40), 'the next 20')
  assert.deepEqual(page3.data.map((v) => v.id), newestFirst.slice(40), 'the last 5')
  assert.equal(page3.has_more, false)
  const listed = [...page1.data, ...page2.data, ...page3.data].map((v) => v.id)
  assert.deepEqual([...listed].sort(), [...created].sort(), 'the union is all 45, with no repeat and no gap')
  assert.ok(!listed.some((id) => chat.includes(id)), 'no page holds a chat video (MGAP-C-043.4)')
})

test('MGAP-C-043.3 limit 500 returns at most value:mgap.videos.list.max_limit videos', async (t) => {
  const clock = new ManualClock()
  const world = await bootApiWorld(t, { clock })
  const created = await createVideos(world, clock, 120)
  const big = await page(world, '?limit=500')
  assert.equal(big.data.length, MGAP_VALUES.listMaxLimit)
  assert.deepEqual(big.data.map((v) => v.id), [...created].reverse().slice(0, MGAP_VALUES.listMaxLimit))
  assert.equal(big.has_more, true)
})
