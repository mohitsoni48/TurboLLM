// A risk page built wrong would let a wrong classifier pass on the real browser, and a fixture server that does not
// wait its turn for 6997 fails whole test files that run at the same time.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { casePage, serveFixtures, takeFixtureTurn } from './computer-browsers'

const TAKEN = 'port 6997 is taken by something this test does not own'

await takeFixtureTurn()

test('a risk case page carries the control, the form and the field the case describes', () => {
  const search = casePage({ action: 'click', control: { kind: 'button', name: 'Book' }, submits_form: { method: 'get', search_role: true } })
  assert.match(search, /<form method="get" action="\/submitted" role="search">/)
  assert.match(search, />Book<\/button>/)
  const card = casePage({ action: 'type', field: { type: 'text', autocomplete: 'cc-number' } })
  assert.match(card, /<input type="text" autocomplete="cc-number"/)
  assert.doesNotMatch(card, /<form/)
  const icon = casePage({ action: 'click', control: { kind: 'button', name: '', accessible_name: 'Delete message' } })
  assert.match(icon, /aria-label="Delete message"/)
})

test('a second fixture server waits for port 6997 until the first one is closed', async (t) => {
  const first = await serveFixtures({})
  if (!first) return void t.skip(TAKEN)
  let served = false
  const waiting = serveFixtures({}).then((second) => {
    served = true
    return second
  })
  // Watched for a failure from the start: a waiter that gives up with an error must fail here, not go unhandled.
  waiting.catch(() => {})
  await sleep(600)
  const servedWhileHeld = served
  await first.close()
  const second = await waiting
  await second?.close()
  assert.equal(servedWhileHeld, false)
  assert.ok(second, 'the port was free and was not taken')
})

test('a fixture server that cannot have port 6997 in the time given answers null', async (t) => {
  const first = await serveFixtures({})
  if (!first) return void t.skip(TAKEN)
  t.after(() => first.close())
  assert.equal(await serveFixtures({}, 500), null)
})

// Windows lets a wildcard listen succeed beside a listener on one address, so no error tells that the port is in use.
test('a fixture server leaves port 6997 to a process that listens on one address only', async (t) => {
  if (process.platform !== 'win32') return void t.skip('only Windows allows the two listens side by side')
  // Held while the other listener starts, so that no other test file is using the port it takes over.
  const held = await serveFixtures({})
  if (!held) return void t.skip(TAKEN)
  const foreign = createServer()
  foreign.listen(6997, '127.0.0.1')
  await once(foreign, 'listening')
  t.after(() => void foreign.close())
  await held.close()
  const beside = await serveFixtures({}, 500)
  await beside?.close()
  assert.equal(beside, null)
})

test('a test file waits for its turn while another one holds it', async (t) => {
  if (process.platform !== 'win32') return void t.skip('only the Windows files run beside each other with a browser')
  const pipe = `\\\\.\\pipe\\turbollm-turn-test-${process.pid}`
  const other = createServer().listen(pipe)
  await once(other, 'listening')
  let taken = false
  const waiting = takeFixtureTurn(pipe).then(() => { taken = true })
  await sleep(300)
  const takenWhileHeld = taken
  other.close()
  await waiting
  assert.equal(takenWhileHeld, false)
  assert.equal(taken, true)
})
