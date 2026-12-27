// A task carried out on this machine's own screen: the same run, approval request and step record as the browser's,
// driven over a fake desktop so that nothing here touches a real screen.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, deferred, FakeDesktop, finish, type ModelReply } from '../test-support/tests/computer-fakes'
import { createHarness, type Harness } from '../test-support/tests/computer-harness'

async function startScreen(h: Harness, task = 'Tidy the note'): Promise<string> {
  const res = await h.api('POST', '/runs', { task, target: 'screen' })
  assert.equal(res.status, 201, res.text)
  return res.body.id
}

test('CU-B-001 the overview says whether this machine\'s screen can be controlled, and why not', async () => {
  const open = await createHarness()
  assert.equal((await open.overview()).screenAvailable, true)
  const closed = await createHarness({ desktop: Object.assign(new FakeDesktop(), { reason: 'Install xdotool to control the screen.' }) })
  const overview = await closed.overview()
  assert.equal(overview.screenAvailable, false)
  assert.equal(overview.screenNote, 'Install xdotool to control the screen.')
})

test('CU-B-002 a screen task starts with no browser installed, and opens no browser', async () => {
  const h = await createHarness({ ids: [] })
  const overview = await h.overview()
  assert.equal(overview.startAvailable, false)
  assert.ok(overview.texts.includes('no-browser'))
  h.model.script = [finish()]
  const id = await startScreen(h)
  const run = await h.state(id, 'finished')
  assert.equal(run.target, 'screen')
  assert.equal(h.browsers.launched.length, 0)
})

test('CU-B-003 every action the model chooses is performed once and recorded with a picture', async () => {
  const h = await createHarness()
  h.model.script = [call('screen_click', { x: 100, y: 200, reason: 'the button' }), call('screen_type', { text: 'hello' }), finish('done')]
  const id = await startScreen(h)
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [
    { type: 'click', x: 100, y: 200, button: 'left' },
    { type: 'type', text: 'hello' },
  ])
  assert.deepEqual(run.steps.map((step) => [step.action, step.result]), [['screen_click', 'done'], ['screen_type', 'done']])
  assert.ok(run.steps.every((step) => step.picture))
  assert.equal((await h.api('GET', `/runs/${id}/pictures/${run.steps[0].picture}`)).status, 200)
  assert.equal(run.answer, 'done')
})

test('CU-B-004 Return asks before it is pressed, and Deny presses nothing', async () => {
  const h = await createHarness()
  h.model.script = [call('screen_key', { key: 'Return' }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  assert.equal(request.kind, 'approval')
  assert.deepEqual(request.risks, ['form'])
  assert.equal((await h.run(id)).state, 'waiting_approval')
  await h.answer(id, request.id, 'deny')
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [])
  assert.equal(run.steps[0].result, 'denied')
  assert.equal(run.steps[0].decision, 'deny')
})

test('CU-B-005 Allow presses it once, and the step keeps the decision', async () => {
  const h = await createHarness()
  h.model.script = [call('screen_key', { key: 'Return' }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  await h.answer(id, request.id, 'allow')
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [{ type: 'key', key: 'Return' }])
  assert.equal(run.steps[0].decision, 'allow')
})

test('CU-B-006 typing into a sign-in window asks, and what is typed is kept out of the record', async () => {
  const h = await createHarness()
  h.desktop.observation = { ...h.desktop.observation, window: { id: 'w3', title: 'Bank — sign in', app: 'firefox' } }
  h.model.script = [call('screen_type', { text: 'hunter2-secret' }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  assert.deepEqual(request.risks, ['sensitive-field'])
  assert.equal(request.text, 'hunter2-secret')
  assert.equal(request.sensitive, true)
  await h.answer(id, request.id, 'allow')
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [{ type: 'type', text: 'hunter2-secret' }])
  assert.ok(!JSON.stringify(run).includes('hunter2-secret'), JSON.stringify(run))
})

test('CU-B-007 the system-wide stop hotkey ends the run from anywhere', async () => {
  const h = await createHarness()
  const waiting = deferred<ModelReply>()
  h.model.script = [waiting]
  const id = await startScreen(h)
  await sleep(30)
  assert.equal((await h.run(id)).state, 'running')
  h.desktop.pressStop()
  const run = await h.state(id, 'stopped')
  assert.equal(run.reason, null)
  waiting.resolve(finish())
})

test('CU-B-008 a machine whose screen cannot be controlled refuses a screen task and says why', async () => {
  const desktop = Object.assign(new FakeDesktop(), { reason: 'Install xdotool to control the screen.' })
  const h = await createHarness({ desktop })
  const res = await h.api('POST', '/runs', { task: 'x', target: 'screen' })
  assert.equal(res.status, 409, res.text)
  assert.equal(res.body.error.code, 'no_screen_control')
  assert.equal(h.desktop.acts.length, 0)
})

test('CU-B-009 an approval is bound to the window it was asked about', async () => {
  const h = await createHarness()
  h.model.script = [call('screen_key', { key: 'Return' }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  // The user switched to another program while the request was on screen.
  h.desktop.observation = { ...h.desktop.observation, window: { id: 'w9', title: 'Something else', app: 'notes' } }
  await h.answer(id, request.id, 'allow')
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [])
  assert.equal(run.steps[0].result, 'changed')
  assert.equal(run.steps[0].decision, 'allow')
})

test('CU-B-010 a screen run asks the user a question and passes the answer back to the model', async () => {
  const h = await createHarness()
  h.model.script = [call('ask_user', { question: 'Which file?' }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  assert.equal(request.kind, 'question')
  assert.equal(request.question, 'Which file?')
  await h.answer(id, request.id, 'answer', 'notes.txt')
  const run = await h.state(id, 'finished')
  assert.equal(run.steps[0].answer, 'notes.txt')
  const seen = JSON.stringify(h.model.inputs.at(-1)?.messages)
  assert.match(seen, /notes\.txt/)
})

test('CU-B-011 only the first tool call of a reply is performed, and a browser tool is not a screen action', async () => {
  const h = await createHarness()
  h.model.script = [
    { content: '', toolCalls: [{ name: 'screen_key', arguments: '{"key":"Tab"}' }, { name: 'screen_type', arguments: '{"text":"no"}' }] },
    call('click', { ref: 'e1' }),
    finish(),
  ]
  const id = await startScreen(h)
  await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [{ type: 'key', key: 'Tab' }])
  const run = await h.run(id)
  assert.equal(run.steps.length, 1)
})

test('CU-B-012 typed text with a line break asks first, and Deny types nothing', async () => {
  const h = await createHarness()
  h.model.script = [call('screen_type', { text: 'send it\n' }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  assert.deepEqual(request.risks, ['form'])
  await h.answer(id, request.id, 'deny')
  await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [])
})

test('CU-B-013 a stop while the hotkey is still being registered releases it', async () => {
  class Slow extends FakeDesktop {
    override watchStop(): Promise<never> {
      return new Promise<never>(() => {})
    }
  }
  const desktop = new Slow()
  const h = await createHarness({ desktop })
  const id = await startScreen(h)
  await sleep(30)
  await h.api('POST', `/runs/${id}/stop`)
  await h.state(id, 'stopped')
  assert.ok(desktop.released > 0, 'the hotkey was left registered')
})
