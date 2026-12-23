// media-store-integrity: the API's video visibility is the parent's access rule asked for own records only
// (MSTI-C-006.1, .2, .3, .6, MSTI-C-105). contract:msti-api-visibility and contract:msti-api-own-object (checks.md);
// the parent read by a remote credential (MSTI-C-006.4) and the permission refusal (MSTI-C-006.5) are pinned by the
// characterisation suite (msti-char-api.test.ts).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/integrity/msti-api-visibility.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type ApiAnswer, type ApiClient, errorOf, until } from '../../api/test/test-support/jobs-api'
import { bootApiStoreWorld, completedVideo, createdVideo } from './test-support/msti-api'
import { FIXTURE_FILES } from './test-support/msti-fixtures'

const LONG = { timeout: 120_000 }
const UNKNOWN_VIDEO = '00000000-0000-4000-8000-000000000000'
const PAGE_LIMIT = 1

/** A refusal's status, error keys, type, code and message with the named ID taken out. */
function refusalShape(answer: ApiAnswer, id: string) {
  const error = errorOf(answer)
  return { status: answer.status, keys: Object.keys((answer.body.error ?? {}) as object).sort(), type: error.type, code: error.code, message: String(error.message).replace(id, '<id>') }
}

/** Every page of `client`'s video list, one video a page, as pages of IDs. */
async function videoPages(client: ApiClient): Promise<string[][]> {
  const pages: string[][] = []
  let after: string | null = null
  for (;;) {
    const page = await client.get(`/v1/videos?limit=${PAGE_LIMIT}${after ? `&after=${after}` : ''}`)
    assert.equal(page.status, 200, `a list page answered ${page.status}`)
    const ids = (page.body.data as { id: string }[]).map((video) => video.id)
    pages.push(ids)
    if (!page.body.has_more || ids.length === 0) return pages
    after = String(page.body.last_id ?? ids.at(-1))
  }
}

test('MSTI-C-006.1 MSTI-C-006.2 MSTI-C-006.3 contract:msti-api-visibility another credential’s video answers its content as unknown, its list holds only its own, and this computer sees and reads every video (vis-006, vis-002)', LONG, async (t) => {
  const w = await bootApiStoreWorld(t, 'MSTI-C-006.1')
  const a = w.remote(['media:generate'])
  const b = w.remote(['media:generate'])
  const va = await completedVideo(w, a.client)
  const vb = await completedVideo(w, b.client)
  const job = (await w.daemon.client.status(va.videoId)).body
  const item = (await w.daemon.client.mediaRead(va.mediaId)).body

  await t.test('MSTI-C-006.1 B’s content of VA answers 404 not_found like an unknown ID', async () => {
    const bContent = await b.client.get(`/v1/videos/${va.videoId}/content`)
    const unknown = await b.client.get(`/v1/videos/${UNKNOWN_VIDEO}/content`)
    assert.equal(bContent.status, 404, `B’s content of VA answered ${bContent.status}`)
    assert.deepEqual(refusalShape(bContent, va.videoId), refusalShape(unknown, UNKNOWN_VIDEO), 'the same status, code and body shape as an unknown ID')
  })
  await t.test('MSTI-C-006.2 B’s list holds VB and no video A created, on every page', async () => {
    const pages = await videoPages(b.client)
    assert.ok(pages.flat().includes(vb.videoId), 'B’s list holds VB')
    assert.deepEqual(pages.flatMap((page) => page.filter((id) => id === va.videoId)), [], 'no page holds VA')
  })
  await t.test('MSTI-C-006.3 this computer retrieves VA, lists VA and VB, and reads VA’s bytes', async () => {
    const retrieve = await w.loopback.get(`/v1/videos/${va.videoId}`)
    assert.deepEqual({ status: retrieve.status, id: retrieve.body.id }, { status: 200, id: va.videoId }, 'the local retrieve returns VA')
    const listed = (await videoPages(w.loopback)).flat()
    assert.ok(listed.includes(va.videoId) && listed.includes(vb.videoId), 'the local list holds VA and VB')
    const content = await w.loopback.download(`/v1/videos/${va.videoId}/content`)
    assert.equal(content.status, 200, `the local content answered ${content.status}`)
    assert.ok(content.bytes.equals(Buffer.from(FIXTURE_FILES.apiVideo().bytes)), 'with VA’s bytes')
  })
  await t.test('nothing changed: VA’s job and media read the same afterwards', async () => {
    assert.deepEqual((await w.daemon.client.status(va.videoId)).body, job, 'VA’s job')
    assert.deepEqual((await w.daemon.client.mediaRead(va.mediaId)).body, item, 'VA’s media item')
  })
})

test('MSTI-C-006.6 contract:msti-api-own-object a remote credential reads its own video in progress, and later completed, exactly as an ungranted key does (vis-005)', LONG, async (t) => {
  const w = await bootApiStoreWorld(t, 'MSTI-C-006.6')
  const a = w.remote(['media:generate'])
  const ungranted = w.ungranted().client
  const va = await createdVideo(w, a.client, { stepsPerPass: 10, holdBeforeStep: 3 })
  await until(async () => (await w.daemon.client.status(va)).body.step === 3, 'VA is held at step 3 of 10', 30_000)
  const fields = (answer: ApiAnswer) => ({ status: answer.status, video: answer.body.status, progress: answer.body.progress, turbollm: answer.body.turbollm })

  const own = await a.client.get(`/v1/videos/${va}`)
  const other = await ungranted.get(`/v1/videos/${va}`)
  assert.equal(own.status, 200, `A’s own read answered ${own.status} ${own.text.slice(0, 200)}`)
  assert.equal(own.body.status, 'in_progress', 'it reads in_progress')
  assert.deepEqual(fields(own), fields(other), 'A’s read equals the ungranted key’s field by field')

  w.backend.release(va)
  await w.events.waitForEnd(va, 60_000)
  const ownDone = await a.client.get(`/v1/videos/${va}`)
  const otherDone = await ungranted.get(`/v1/videos/${va}`)
  assert.equal(ownDone.body.status, 'completed', 'after the end it reads completed')
  assert.deepEqual(fields(ownDone), fields(otherDone), 'both read completed alike')
})
