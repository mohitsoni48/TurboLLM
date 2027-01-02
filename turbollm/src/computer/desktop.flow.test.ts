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
  const open = await createHarness({ vision: true })
  assert.equal((await open.overview()).screenAvailable, true)
  const closed = await createHarness({ vision: true, desktop: Object.assign(new FakeDesktop(), { reason: 'Install xdotool to control the screen.' }) })
  const overview = await closed.overview()
  assert.equal(overview.screenAvailable, false)
  assert.equal(overview.screenNote, 'Install xdotool to control the screen.')
})

test('CU-B-002 a screen task starts with no browser installed, and opens no browser', async () => {
  const h = await createHarness({ vision: true, ids: [] })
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
  const h = await createHarness({ vision: true })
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
  const h = await createHarness({ vision: true })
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
  const h = await createHarness({ vision: true })
  h.model.script = [call('screen_key', { key: 'Return' }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  await h.answer(id, request.id, 'allow')
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [{ type: 'key', key: 'Return' }])
  assert.equal(run.steps[0].decision, 'allow')
})

test('CU-B-006 typing into a sign-in window asks, and what is typed is kept out of the record', async () => {
  const h = await createHarness({ vision: true })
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
  const h = await createHarness({ vision: true })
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
  const h = await createHarness({ vision: true, desktop })
  const res = await h.api('POST', '/runs', { task: 'x', target: 'screen' })
  assert.equal(res.status, 409, res.text)
  assert.equal(res.body.error.code, 'no_screen_control')
  assert.equal(h.desktop.acts.length, 0)
})

test('CU-B-009 an approval is bound to the window it was asked about', async () => {
  const h = await createHarness({ vision: true })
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
  const h = await createHarness({ vision: true })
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
  const h = await createHarness({ vision: true })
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
  const h = await createHarness({ vision: true })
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
  const h = await createHarness({ vision: true, desktop })
  const id = await startScreen(h)
  await sleep(30)
  await h.api('POST', `/runs/${id}/stop`)
  await h.state(id, 'stopped')
  assert.ok(desktop.released > 0, 'the hotkey was left registered')
})

const window = (id: string, title: string, app: string) => ({ id, title, app })

test('CU-B-014 an approval does not count once the same window shows something else', async () => {
  const h = await createHarness({ vision: true })
  h.desktop.observation = { ...h.desktop.observation, window: window('w1', 'Draft', 'firefox') }
  h.model.script = [call('screen_key', { key: 'Return' }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  // A browser keeps one window for all its tabs.
  h.desktop.observation = { ...h.desktop.observation, window: window('w1', 'Checkout', 'firefox') }
  await h.answer(id, request.id, 'allow')
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [])
  assert.deepEqual([run.steps[0].result, run.steps[0].decision], ['changed', 'allow'])
})

test('CU-B-015 text judged for one window is not typed into another that opened while the model replied', async () => {
  const h = await createHarness({ vision: true })
  const reply = deferred<ModelReply>()
  h.model.script = [reply, finish()]
  const id = await startScreen(h)
  for (const end = Date.now() + 5_000; h.model.inputs.length === 0 && Date.now() < end; await sleep(5));
  h.desktop.observation = { ...h.desktop.observation, window: window('w3', 'Bank — sign in', 'firefox') }
  reply.resolve(call('screen_type', { text: 'shopping list' }))
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [])
  assert.equal(run.steps[0].result, 'changed')
  assert.equal(run.steps[0].decision, undefined)
})

test('CU-B-016 a click is judged by the window at the point, not by the one with the focus', async () => {
  const h = await createHarness({ vision: true })
  h.desktop.at = (x) => (x > 600 ? window('w2', 'Turbo Thing Setup', 'setup') : h.desktop.observation.window)
  h.model.script = [call('screen_click', { x: 700, y: 10 }), call('screen_double_click', { x: 10, y: 10 }), finish()]
  const id = await startScreen(h)
  const request = await h.pending(id)
  assert.deepEqual(request.risks, ['name'])
  assert.equal(request.site, 'Turbo Thing Setup (setup)')
  await h.answer(id, request.id, 'allow')
  await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts.map((act) => act.type), ['click', 'double_click'])
})

test('CU-B-017 the wheel is judged by the window under the pointer', async () => {
  const h = await createHarness({ vision: true })
  h.desktop.observation = { ...h.desktop.observation, pointer: { x: 900, y: 9 } }
  h.desktop.at = (x) => (x === 900 ? window('w2', 'Uninstall', 'setup') : null)
  h.model.script = [call('screen_scroll', { direction: 'down' }), finish()]
  const id = await startScreen(h)
  assert.deepEqual((await h.pending(id)).risks, ['name'])
})

test('CU-B-018 a password pressed key by key asks each time and is kept out of the record', async () => {
  const h = await createHarness({ vision: true })
  h.desktop.observation = { ...h.desktop.observation, window: window('w3', 'Bank — sign in', 'firefox') }
  const keys = ['q', '7', 'shift+x']
  h.model.script = [...keys.map((key) => call('screen_key', { key })), call('screen_key', { key: 'BackSpace' }), finish('typed q7X')]
  const id = await startScreen(h)
  for (const text of ['q', '7', 'X']) {
    const request = await h.pending(id)
    assert.deepEqual([request.risks, request.target, request.text, request.sensitive], [['sensitive-field'], '[hidden]', text, true])
    await h.answer(id, request.id, 'allow')
  }
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts.map((act) => act.type === 'key' && act.key), [...keys, 'BackSpace'])
  assert.deepEqual(run.steps.map((step) => step.target), ['[hidden]', '[hidden]', '[hidden]', 'BackSpace'])
  assert.equal(run.answer, 'typed [hidden]')
})

test('CU-B-019 a model that cannot see images is refused a screen task, and the overview says why', async () => {
  const h = await createHarness()
  const overview = await h.overview()
  assert.equal(overview.screenAvailable, false)
  assert.match(overview.screenNote ?? '', /cannot see images/)
  const res = await h.api('POST', '/runs', { task: 'x', target: 'screen' })
  assert.equal(res.status, 409, res.text)
  assert.equal(res.body.error.code, 'no_vision')
  assert.match(res.body.error.message, /cannot see images/)
})

test('CU-B-020 a point outside the screen is refused instead of clicking at the edge', async () => {
  const h = await createHarness({ vision: true })
  h.model.script = [call('screen_click', { x: 1280, y: 5 }), call('screen_double_click', { x: 5, y: 800 }), call('screen_click', { x: 1279, y: 799 }), finish()]
  const id = await startScreen(h)
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.desktop.acts, [{ type: 'click', x: 1279, y: 799, button: 'left' }])
  assert.match(run.steps[0].result, /^failed: .*outside/)
})
