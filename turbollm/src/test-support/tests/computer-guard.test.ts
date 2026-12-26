import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guardOver } from './computer-guard'

test('the stand-in sessions report what the guard answered to a held request', async () => {
  const guard = await guardOver({ page: 'http://site.example/', resolver: async () => ['93.184.215.14'] })
  assert.equal(await guard.hold('http://site.example/a.png', 'Image').settled(), 'send')
  assert.equal(await guard.hold('http://192.168.1.1/a.png', 'Image', { Origin: 'http://site.example' }).settled(), 'refuse')
})

test('a move announced as a page\'s is put to the gate as not the user\'s', async () => {
  const guard = await guardOver({ page: 'http://site.example/', resolver: async () => ['93.184.215.14'] })
  const asked: (boolean | undefined)[] = []
  guard.ask(async (request) => { asked.push(request.byUser); return true })
  for (const by of ['page', 'user-typed'] as const) {
    guard.announce(by, 'http://other.example/')
    await guard.hold('http://other.example/', 'Document').settled()
    guard.arrive()
  }
  assert.deepEqual(asked, [false, true])
})
