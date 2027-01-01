// The blur is a display decision only (MGNB-C-103): every byte that leaves TurboLLM for a flagged item is the stored
// file, with no reveal first and no verdict attached. flow:mgnb-download-unrevealed (the gallery's download address and
// transfer route, unchanged), flow:mgnb-export-unchanged (the gallery's with-media export, unchanged) and
// contract:mgnb-api-unchanged (media-generation/api's OpenAI-compatible routes, MGAP-C-010, -013, -040 to -042, not
// built yet: SF-3, owner: written against the contract anyway). The web target drives the same through its screens.
import assert from 'node:assert/strict'
import { hasFfmpeg } from '../../gallery/test/test-support/video-tools'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { inspectExport } from '../../gallery/test/test-support/export-archive'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { until } from '../../test/test-support/forward-wait'
import { ChatFixture, mediaDir, sha256 } from '../../test/test-support/store-fixture'
import type { MediaFile } from '../../test/test-support/store-fixture'
import { bootNsfwDaemon, finalVerdict, type NsfwWorld, setBlur, verdictRead } from './test-support/nsfw-daemon'
import { nsfwFixtureHash, nsfwImage, nsfwVideo } from './test-support/nsfw-spec'

const VERDICT_WORDS = /(?<![a-z])(nsfw|flagged|unchecked|pending|safe|verdict)(?![a-z])/i

function storedHash(w: NsfwWorld, mediaId: string): string {
  return sha256(readFileSync(join(mediaDir(w.daemon), mediaId)))
}

/** Registers `file` under a new assistant message of `conversation` and waits until it reads flagged. */
async function flaggedInChat(w: NsfwWorld, fixture: ChatFixture, conversation: string, file: MediaFile): Promise<string> {
  const message = fixture.answer(conversation)
  const answer = await w.daemon.client.register(file, { origin: { kind: 'chat', ...message } })
  assert.ok(answer.status < 300, `registering ${file.filename} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`)
  const verdict = await finalVerdict(w, answer.body.id, 30_000)
  assert.equal(verdict.nsfw_verdict, 'flagged', `precondition: ${file.filename} reads flagged`)
  return answer.body.id
}

async function downloaded(gallery: GalleryClient, mediaId: string): Promise<Buffer> {
  const address = await gallery.address(mediaId, { purpose: 'download', tz: 'UTC' })
  assert.equal(address.status, 200, `the download address answered ${address.status} ${JSON.stringify(address.body).slice(0, 200)}`)
  const file = await gallery.transfer(address.body.url)
  assert.equal(file.status, 200, `the download answered ${file.status}`)
  return file.bytes
}

test('MGNB-C-001.3 flow:mgnb-download-unrevealed downloading a flagged image and a flagged video gives bytes identical to the stored files, with no reveal first', { skip: !hasFfmpeg() && 'this host has no ffmpeg, which writes the video fixtures' }, async (t) => {
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)
  const fixture = new ChatFixture(w.daemon, 'MGNB-C-001.3')
  const chat = await fixture.chat('Flagged media')
  const image = await flaggedInChat(w, fixture, chat, nsfwImage('image-flagged.png'))
  const video = await flaggedInChat(w, fixture, chat, nsfwVideo('video-flagged.mp4'))
  const gallery = GalleryClient.owner(w.daemon.origin)

  const imageBytes = await downloaded(gallery, image)
  const videoBytes = await downloaded(gallery, video)

  assert.equal(sha256(imageBytes), storedHash(w, image), 'the image equals the stored file')
  assert.equal(sha256(imageBytes), nsfwFixtureHash('image-flagged.png'), 'and the fixture')
  assert.equal(sha256(videoBytes), storedHash(w, video), 'the video equals the stored file')
  assert.equal((await verdictRead(w.daemon, image)).nsfw_verdict, 'flagged', 'the item is still flagged')
})

test('MGNB-C-001.5 flow:mgnb-export-unchanged a with-media chat export carries a flagged image and a flagged video byte-identical to the stored files', { skip: !hasFfmpeg() && 'this host has no ffmpeg, which writes the video fixtures' }, async (t) => {
  const w = await bootNsfwDaemon(t)
  await setBlur(w.daemon, true)
  const fixture = new ChatFixture(w.daemon, 'MGNB-C-001.5')
  const chat = await fixture.chat('Flagged media')
  const items = [await flaggedInChat(w, fixture, chat, nsfwImage('image-flagged.png')), await flaggedInChat(w, fixture, chat, nsfwVideo('video-flagged.mp4'))]
  const gallery = GalleryClient.owner(w.daemon.origin)

  const address = await gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
  assert.equal(address.status, 200, `the with-media export address answered ${address.status} ${JSON.stringify(address.body).slice(0, 200)}`)
  const file = await gallery.transfer(address.body.url)
  assert.equal(file.status, 200)
  const archive = inspectExport(file.bytes)

  assert.deepEqual(archive.entries.map((entry) => entry.sha256).sort(), items.map((id) => storedHash(w, id)).sort(), 'both files byte-identical to the stored ones')
  for (const id of items) assert.equal((await verdictRead(w.daemon, id)).nsfw_verdict, 'flagged', 'still flagged after the export')
})

/** Every key and string value of `body` at any depth, except `b64_json` payloads (compared by bytes instead). */
function wordsOf(body: unknown): string[] {
  if (Array.isArray(body)) return body.flatMap(wordsOf)
  if (body === null || typeof body !== 'object') return typeof body === 'string' ? [body] : []
  return Object.entries(body).flatMap(([key, value]) => [key, ...(key === 'b64_json' ? [] : wordsOf(value))])
}

function assertNoVerdict(what: string, response: Response, body: unknown): void {
  for (const word of wordsOf(body)) assert.doesNotMatch(word, VERDICT_WORDS, `${what}: the body names a verdict in ${word}`)
  for (const [name, value] of response.headers) assert.doesNotMatch(`${name}: ${value}`, VERDICT_WORDS, `${what}: a header names a verdict`)
}

async function openAi(w: NsfwWorld, method: string, path: string, body?: unknown): Promise<{ response: Response; json: Record<string, unknown> }> {
  const response = await fetch(`${w.daemon.origin}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })
  const text = await response.text()
  assert.equal(response.status, 200, `${method} ${path} answered ${response.status} ${text.slice(0, 300)}`)
  return { response, json: JSON.parse(text) as Record<string, unknown> }
}

/** The newest item of the store: the one the call just made (one job at a time in this test). */
async function newestItem(w: NsfwWorld): Promise<string> {
  const listing = await w.daemon.client.list()
  assert.equal(listing.status, 200)
  return listing.body.items[0].id
}

for (const blur of [true, false]) {
  test(`MGNB-C-001.4 contract:mgnb-api-unchanged with the setting ${blur ? 'on' : 'off'} the image and video endpoints return the stored bytes of a flagged item and name no verdict`,
    { skip: !hasFfmpeg() && 'this host has no ffmpeg, which writes the video fixtures' },  async (t) => {
    const w = await bootNsfwDaemon(t)
    await setBlur(w.daemon, blur)
    const image = nsfwImage('image-flagged.png')
    w.backend.next({ outputs: [{ name: 'out.png', declaredType: 'image/png', bytes: image.bytes }] })
    w.backend.next({ outputs: [{ name: 'out.png', declaredType: 'image/png', bytes: image.bytes }] })
    w.backend.next({ outputs: [{ name: 'out.mp4', declaredType: 'video/mp4', bytes: nsfwVideo('video-flagged.mp4').bytes }] })

    const inline = await openAi(w, 'POST', '/v1/images/generations', { prompt: 'fox', response_format: 'b64_json' })
    const inlineItem = await newestItem(w)
    const linked = await openAi(w, 'POST', '/v1/images/generations', { prompt: 'fox', response_format: 'url' })
    const created = await openAi(w, 'POST', '/v1/videos', { prompt: 'fox' })
    const videoId = String(created.json.id)
    const completed = await until(async () => {
      const read = await openAi(w, 'GET', `/v1/videos/${videoId}`)
      return read.json.status === 'completed' ? read : undefined
    }, 'the video to complete', 60_000)
    const content = await fetch(`${w.daemon.origin}/v1/videos/${videoId}/content`, { signal: AbortSignal.timeout(60_000) })
    const contentBytes = Buffer.from(await content.arrayBuffer())
    const videoItem = await newestItem(w)
    if (!blur) await setBlur(w.daemon, true)
    assert.equal((await finalVerdict(w, inlineItem)).nsfw_verdict, 'flagged', 'the item behind the answers reads flagged, so the check can fail')

    const b64 = ((inline.json.data as { b64_json: string }[])[0]).b64_json
    assert.equal(sha256(Buffer.from(b64, 'base64')), storedHash(w, inlineItem), 'b64_json decodes to the stored file')
    const url = ((linked.json.data as { url: string }[])[0]).url
    const fetched = await fetch(url, { signal: AbortSignal.timeout(60_000) })
    assert.equal(sha256(Buffer.from(await fetched.arrayBuffer())), nsfwFixtureHash('image-flagged.png'), 'the url serves the stored bytes')
    assert.equal(content.status, 200)
    assert.equal(sha256(contentBytes), storedHash(w, videoItem), 'the video content is the stored file')
    for (const [what, call] of [['images b64_json', inline], ['images url', linked], ['videos create', created], ['videos retrieve', completed]] as const) {
      assertNoVerdict(what, call.response, call.json)
    }
    assertNoVerdict('videos content', content, null)
    assertNoVerdict('url fetch', fetched, null)
  })
}
