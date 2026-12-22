// checks.md contract:mgap-url-answer and flow:mgap-url-lifetime on the api-daemon: `response_format: url` answers an
// absolute address of the parent media read on the origin the request arrived on, which needs a credential and lasts
// until the item is deleted (MGAP-C-013.2 to .5, MGAP-C-103, MGAP-C-108). The remote caller arrives on the remote-access
// ingress (an in-process request with the tunnel's Host), so its address is checked by path and fetched there.
import assert from 'node:assert/strict'
import test from 'node:test'
import { ManualClock } from '../../test/test-support/media-daemon'
import { bootFromConfigDir } from '../../test/test-support/store-access'
import { TestBackend } from '../../test/test-support/test-backend'
import { fixtureBytes } from '../../test/test-support/vectors'
import { bootApiWorld, dataOf, turbollmOf } from './test-support/jobs-api'

const GENERATIONS = '/v1/images/generations'
const EIGHT_DAYS_MS = 8 * 24 * 3600 * 1000

test('MGAP-C-013.2 with response_format url every data entry is an absolute address on the origin the request used, and no b64_json', async (t) => {
  const world = await bootApiWorld(t)
  const local = await world.loopback.json('POST', GENERATIONS, { prompt: 'a red fox', response_format: 'url' }).answer
  const block = turbollmOf(local)
  const data = dataOf(local)
  assert.equal(data.length, block.media_ids.length)
  data.forEach((entry, index) => {
    assert.deepEqual(Object.keys(entry), ['url'], `entry ${index} carries url only`)
    assert.equal(entry.url, `${world.daemon.origin}/api/v1/media/${block.media_ids[index]}/file`, `entry ${index} is on 127.0.0.1 and the loopback port`)
  })
  const remote = world.remote(['media:generate'])
  const answer = await remote.client.json('POST', GENERATIONS, { prompt: 'a red fox', response_format: 'url' }).answer
  for (const [index, entry] of dataOf(answer).entries()) {
    const address = new URL(String(entry.url))
    assert.equal(address.pathname, `/api/v1/media/${turbollmOf(answer).media_ids[index]}/file`, 'the remote entry is the parent media read address')
    assert.equal(entry.b64_json, undefined)
  }
})

test('MGAP-C-013.3 MGAP-C-013.4 a returned url fetched with media:generate gives the item bytes; fetched with no key it answers 401', async (t) => {
  const world = await bootApiWorld(t)
  const { client, caller } = world.remote(['media:generate'])
  const answer = await client.json('POST', GENERATIONS, { prompt: 'a red fox', response_format: 'url' }).answer
  turbollmOf(answer)
  const path = new URL(String(dataOf(answer)[0]?.url)).pathname
  const fetched = await caller.response('GET', path)
  assert.equal(fetched.status, 200, `the url answered ${fetched.status}`)
  assert.match(fetched.headers.get('content-type') ?? '', /^image\//)
  assert.ok(Buffer.from(await fetched.arrayBuffer()).equals(fixtureBytes('output-with-metadata.png')), 'the bytes of the stored item')
  const anonymous = await caller.responseWithoutCredential('GET', path)
  assert.equal(anonymous.status, 401, 'another machine without a key is refused')
})

test('MGAP-C-013.5 a returned url still serves the item eight days and a restart later, and after the item is deleted answers as deleted', async (t) => {
  const clock = new ManualClock()
  const world = await bootApiWorld(t, { clock })
  const answer = await world.loopback.json('POST', GENERATIONS, { prompt: 'a red fox', response_format: 'url' }).answer
  const mediaId = turbollmOf(answer).media_ids[0]
  const url = new URL(String(dataOf(answer)[0]?.url))
  assert.equal(url.search, '', 'the address carries no expiry parameter')
  clock.advance(EIGHT_DAYS_MS)
  await world.stop()
  const restarted = await bootFromConfigDir(world.daemon.dataDir, { backends: { test: new TestBackend() }, clock, platform: 'desktop' })
  t.after(() => restarted.stop())
  const weekLater = await fetch(`${restarted.origin}${url.pathname}`)
  assert.equal(weekLater.status, 200, 'the address serves the item a week and a restart later')
  assert.ok(Buffer.from(await weekLater.arrayBuffer()).equals(fixtureBytes('output-with-metadata.png')))
  const deleted = await restarted.client.deleteMedia(mediaId)
  assert.ok(deleted.status < 300, `the media delete answered ${deleted.status}`)
  const afterDelete = await fetch(`${restarted.origin}${url.pathname}`)
  const parentAnswer = await restarted.client.mediaFile(mediaId)
  assert.notEqual(afterDelete.status, 200, 'the deleted item is no longer served')
  assert.equal(afterDelete.status, parentAnswer.status, 'the address answers as the parent media read answers a deleted item')
})
