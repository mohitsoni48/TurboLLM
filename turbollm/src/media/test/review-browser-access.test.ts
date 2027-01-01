// A web page on another site must not use the media endpoints, and a caller with no key from another machine must not
// change workflows or model files (review of #447, points 2 and 3).
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { type TestContext, test } from 'node:test'
import { hashKey } from '../../auth'
import { bootMediaDaemon } from './test-support/media-daemon'

async function boot(t: TestContext): Promise<string> {
  const daemon = await bootMediaDaemon({ configure: (c) => { c.daemon.requireApiKey = false; c.daemon.lanBind = true } })
  t.after(() => daemon.stop())
  return daemon.origin
}

/** node:http, as fetch may not set Host. */
function send(origin: string, method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(`${origin}${path}`, { method, headers }, (res) => {
      let body = ''
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

test('a cross-site browser request without a key may not read, make or delete videos', async (t) => {
  const origin = await boot(t)
  const crossSite = { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }
  for (const [method, path] of [['GET', '/v1/videos'], ['POST', '/v1/videos'], ['DELETE', '/v1/videos/video_x'], ['GET', '/v1/videos/video_x/content'], ['POST', '/v1/images/generations']]) {
    assert.equal((await send(origin, method, path, crossSite)).status, 403, `${method} ${path}`)
  }
  assert.equal((await send(origin, 'GET', '/v1/videos')).status, 200, 'a CLI or SDK, which sends neither header')
  assert.equal((await send(origin, 'GET', '/v1/videos', { 'sec-fetch-site': 'same-origin' })).status, 200, 'the app itself')
})

test('a keyless caller that is not this machine may not change workflows or model files', async (t) => {
  const origin = await boot(t)
  // A Host naming another machine gets no loopback trust, as a request from the LAN gets none.
  const stranger = { host: 'turbollm.other.example' }
  const base = '/api/v1/media-generation/workflows'
  const writes = [['POST', `${base}/recheck`], ['POST', `${base}/imports`], ['DELETE', `${base}/workflows/w1`], ['PUT', `${base}/active/text_to_image`], ['POST', `${base}/models/text_to_image/downloads`], ['POST', `${base}/models/text_to_image/removal`]]
  for (const [method, path] of writes) {
    const answer = await send(origin, method, path, stranger)
    assert.equal(answer.status, 403, `${method} ${path}: ${answer.body}`)
    assert.match(answer.body, /api_key_required/, `${method} ${path}`)
  }
  assert.equal((await send(origin, 'POST', `${base}/recheck`)).status, 202, 'this machine still may')
})

test('a linked device’s key that may only generate media may not change workflows or model files', async (t) => {
  const token = 'tllm-review-linked-device'
  const daemon = await bootMediaDaemon({
    configure: (c) => {
      c.daemon.requireApiKey = false
      c.daemon.lanBind = true
      c.apiKeys.push({ id: 'k1', name: 'phone', hash: hashKey(token), prefix: 'tllm-rev', createdAt: new Date(0).toISOString(), lastUsedAt: null, grant: { capabilities: ['media:generate'] } })
    },
  })
  t.after(() => daemon.stop())
  const headers = { host: 'turbollm.other.example', authorization: `Bearer ${token}` }
  const base = '/api/v1/media-generation/workflows'
  for (const [method, path] of [['POST', `${base}/imports`], ['DELETE', `${base}/workflows/w1`], ['POST', `${base}/models/text_to_image/removal`]]) {
    assert.equal((await send(daemon.origin, method, path, headers)).status, 403, `${method} ${path}`)
  }
})
