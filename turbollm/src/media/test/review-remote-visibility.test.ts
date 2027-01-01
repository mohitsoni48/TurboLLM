// A remote-access credential reaches the media items it made and, when it may also read chats (`models:use`), the
// items a chat shows. Any other item answers as unknown on every media route, and no listing or notice names it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { textToImage } from './test-support/media-daemon'
import { IngressCaller } from './test-support/store-access'
import { fixtureFile, storedRecord } from './test-support/store-fixture'
import { bootStoreWorld } from './test-support/store-world'

test('a remote credential sees its own items and chat items, never another caller’s', async (t) => {
  const w = await bootStoreWorld(t, 'review-remote-visibility')
  const chat = await w.fixture.chat('C1')
  w.fixture.question(chat, 'a fox please')
  const reply = w.fixture.answer(chat)
  const inChat = (await w.fixture.generate(w.events, textToImage('a red fox', { origin: { kind: 'chat', ...reply } }))).mediaIds[0]
  const other = storedRecord(await w.daemon.client.register(fixtureFile('output-second.png'), { origin: { kind: 'api', request: 'owner-api' } }), 'owner registers').id

  const reader = IngressCaller.open(w.daemon, ['media:generate', 'models:use'])
  const blind = IngressCaller.open(w.daemon, ['media:generate'])
  t.after(() => { reader.close(); blind.close() })
  const events = await reader.subscribe()
  t.after(() => events.close())

  const status = async (caller: IngressCaller, method: string, path: string, body?: unknown) => (await caller.call(method, path, body)).status
  const listed = async (caller: IngressCaller, path: string) => ((await caller.call(method(), path)).body as { items: { id: string }[] }).items.map((i) => i.id)
  const method = () => 'GET'

  for (const [name, call] of [
    ['read', () => status(reader, 'GET', `/api/v1/media/${other}`)],
    ['gallery read', () => status(reader, 'GET', `/api/v1/media-generation/gallery/items/${other}`)],
    ['address', () => status(reader, 'POST', `/api/v1/media/${other}/address`, { purpose: 'view' })],
    ['delete', () => status(reader, 'DELETE', `/api/v1/media/${other}`)],
  ] as const) assert.equal(await call(), 404, `${name} of another caller's item`)
  assert.equal((await reader.mediaFile(other)).status, 404, 'its bytes')
  assert.equal((await reader.mediaFile(inChat)).status, 200, 'an item a chat shows')
  assert.equal((await blind.mediaFile(inChat)).status, 404, 'a chat item, without reading chats')

  for (const path of ['/api/v1/media', '/api/v1/media-generation/gallery/items']) {
    assert.deepEqual(await listed(reader, path), [inChat], `${path} for a chat reader`)
    assert.deepEqual(await listed(blind, path), [], `${path} without reading chats`)
  }
  const chats = await blind.call('GET', '/api/v1/media-generation/gallery/chat-options')
  assert.deepEqual(chats.body, { chats: [] }, 'no chat titles without reading chats')
  const summary = await reader.call('GET', '/api/v1/media/summary')
  assert.equal((summary.body as { total: { count: number } }).total.count, 1, 'the summary counts what it lists')

  await w.daemon.client.call('DELETE', `/api/v1/media/${other}`)
  const own = await w.daemon.client.register(fixtureFile('input-4x4.png'), { origin: { kind: 'api', request: 'barrier' } })
  await w.events.waitFor((e) => e.event === 'media.added' && e.data.id === storedRecord(own, 'barrier').id, 'the barrier notice')
  assert.ok(!events.events.some((e) => e.data.id === other), 'no notice names another caller’s item')
})
