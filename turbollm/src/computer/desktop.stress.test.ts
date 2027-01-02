// Hard cases for a screen run itself: a second run, a stop mid-approval, a desktop that cannot be read, a model that
// keeps sending unusable replies, and a model that would click for ever. Driven over the fake desktop.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, FakeDesktop, finish } from '../test-support/tests/computer-fakes'
import { createHarness, type Harness } from '../test-support/tests/computer-harness'

const TERMINAL = ['finished', 'failed', 'stopped', 'interrupted']

async function startScreen(h: Harness, task = 'Stress the screen'): Promise<string> {
  const res = await h.api('POST', '/runs', { task, target: 'screen' })
  assert.equal(res.status, 201, res.text)
  return res.body.id
}

/** The run as it settles: a run that never ends is the failure this waits to catch. */
async function settled(h: Harness, id: string): Promise<{ state: string }> {
  const end = Date.now() + 10_000
  for (;;) {
    const run = await h.run(id)
    if (TERMINAL.includes(run.state)) return run
    assert.ok(Date.now() < end, `the run was still ${run.state} after ten seconds`)
    await sleep(10)
  }
}

test('CU-S-001 a second screen run is refused while one is still open', async () => {
  const h = await createHarness({ vision: true })
  h.model.script = [call('screen_key', { key: 'Return' }), finish()]
  const id = await startScreen(h)
  await h.pending(id)
  const again = await h.api('POST', '/runs', { task: 'a second task', target: 'screen' })
  assert.equal(again.status, 409, again.text)
  assert.equal((await h.run(id)).state, 'waiting_approval')
  assert.equal((await h.overview()).activeRun?.id, id)
})

test('CU-S-002 stopping while an approval waits ends the run and presses nothing', async () => {
  const h = await createHarness({ vision: true })
  h.model.script = [call('screen_key', { key: 'Return' }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  const stop = await h.api('POST', `/runs/${id}/stop`)
  assert.ok(stop.status < 300, stop.text)
  assert.equal((await settled(h, id)).state, 'stopped')
  assert.deepEqual(h.desktop.acts, [])
  // An answer that arrives after the stop changes nothing: the press never happens.
  await h.answer(id, request.id, 'allow')
  assert.deepEqual(h.desktop.acts, [])
})

test('CU-S-003 a desktop that cannot read the screen ends the run instead of hanging', async () => {
  class Blind extends FakeDesktop {
    override async observe(): Promise<never> {
      throw new Error('the screen could not be read')
    }
  }
  const desktop = new Blind()
  const h = await createHarness({ vision: true, desktop })
  h.model.script = [call('screen_click', { x: 10, y: 10 }), finish('never')]
  const id = await startScreen(h)
  const run = await settled(h, id)
  assert.notEqual(run.state, 'running')
  assert.deepEqual(desktop.acts, [])
})

test('CU-S-004 replies with no usable action never reach the desktop, and end the run', async () => {
  const h = await createHarness({ vision: true })
  h.model.script = [
    call('screen_click', { x: 'the button', y: 10 }),
    call('screen_type', { text: '' }),
    call('screen_key', { key: 'hyper+q' }),
    finish('this should never be reached'),
  ]
  const id = await startScreen(h)
  const run = await settled(h, id)
  assert.deepEqual(h.desktop.acts, [])
  assert.equal(run.state, 'failed')
})

test('CU-S-005 a model that clicks for ever is stopped by the step limit', async () => {
  const h = await createHarness({ vision: true })
  h.model.script = Array.from({ length: 60 }, () => call('screen_click', { x: 1, y: 1 }))
  const id = await startScreen(h)
  const run = await settled(h, id)
  assert.equal(run.state, 'failed')
  assert.ok(h.desktop.acts.length <= 50, `${h.desktop.acts.length} actions`)
})
