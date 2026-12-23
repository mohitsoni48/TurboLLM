// media-store-integrity: the API's video content answers through the one serve step, with the stored content type and
// nosniff, and names the size in a 416 (MSTI-C-004.9, .10, .11, MSTI-C-104). contract:msti-api-content-headers
// (checks.md), each answer judged against its `msti_serve_answer` case.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/integrity/msti-api-content.test.ts
import { test } from 'node:test'
import { apiVideoScript, bootApiStoreWorld, completedVideo, webmVideoScript } from './test-support/msti-api'
import { FIXTURE_FILES } from './test-support/msti-fixtures'
import { apiContent, assertServed, serveCase } from './test-support/serve-answers'

const LONG = { timeout: 120_000 }

test('MSTI-C-004.9 MSTI-C-004.10 MSTI-C-004.11 contract:msti-api-content-headers the API content answers the stored type with nosniff, a range with nosniff, and 416 naming the size (sa-015, sa-016, sa-017)', LONG, async (t) => {
  const w = await bootApiStoreWorld(t, 'MSTI-C-004.9')
  const ungranted = w.ungranted().client
  const webm = await completedVideo(w, ungranted, webmVideoScript())
  const mp4 = await completedVideo(w, ungranted, apiVideoScript())
  const stored = { webm: FIXTURE_FILES.videoSmall().bytes, mp4: FIXTURE_FILES.apiVideo().bytes }

  await t.test('sa-015 MSTI-C-004.9 MSTI-C-004.10 a WebM video answers video/webm with nosniff and its bytes', async () => {
    assertServed(await apiContent(ungranted, webm.videoId, null), serveCase('sa-015'), stored.webm, webm.mediaId)
  })
  await t.test('MSTI-C-004.10 an MP4 video answers video/mp4 with nosniff', async () => {
    const whole = await apiContent(ungranted, mp4.videoId, null)
    assertServed(whole, { ...serveCase('sa-016'), expect: { status: 200, headers: { 'content-type': 'video/mp4', 'x-content-type-options': 'nosniff', 'content-length': '16707' }, first: 0, last: 16706 } }, stored.mp4, mp4.mediaId)
  })
  await t.test('sa-016 MSTI-C-004.10 a range answers 206 with those bytes and nosniff', async () => {
    assertServed(await apiContent(ungranted, mp4.videoId, 'bytes=1000-1999'), serveCase('sa-016'), stored.mp4, mp4.mediaId)
  })
  await t.test('sa-017 MSTI-C-004.11 a range past the end answers 416 with content-range bytes */16707', async () => {
    assertServed(await apiContent(ungranted, mp4.videoId, 'bytes=20000-'), serveCase('sa-017'), stored.mp4, mp4.mediaId)
  })
})
