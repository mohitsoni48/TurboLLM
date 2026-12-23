// The Computer fixtures themselves: a wrong fake would let a wrong implementation pass.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deferred, FakeClock, FakePage, ScriptedModel } from './computer-fakes'

test('the fake clock fires due timers in time order and forgets cleared ones', () => {
  const clock = new FakeClock()
  const start = clock.now()
  const fired: string[] = []
  clock.setTimeout(() => fired.push('late'), 20)
  clock.setTimeout(() => fired.push(`early at ${clock.now() - start}`), 10)
  clock.clearTimeout(clock.setTimeout(() => fired.push('cleared'), 5))
  clock.advance(30)
  assert.deepEqual(fired, ['early at 10', 'late'])
  assert.equal(clock.now() - start, 30)
})

test('the scripted model holds a reply until it is aborted, and counts the abort', async () => {
  const model = new ScriptedModel()
  model.script = [deferred()]
  const stop = new AbortController()
  const reply = model.complete({ messages: [] }, stop.signal)
  stop.abort()
  await assert.rejects(reply, { name: 'AbortError' })
  assert.equal(model.aborted, 1)
  assert.equal(model.inputs.length, 1)
})

test('the fake page records each action and moves only when an open succeeds', async () => {
  const page = new FakePage()
  page.onAct = () => ({ ok: false })
  await page.act({ type: 'open', url: 'https://a.example/' })
  assert.equal(page.url, 'https://example.org/')
  page.onAct = () => undefined
  await page.act({ type: 'open', url: 'https://a.example/' })
  assert.equal(page.url, 'https://a.example/')
  assert.equal(page.acts.length, 2)
})
