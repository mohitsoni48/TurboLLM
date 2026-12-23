// Approvals, where the agent may go, stopping and recovery.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ActResult, ModelReply, PageElement } from '../test-support/tests/computer-fakes'
import { button, call, click, deferred, finish, passwordField } from '../test-support/tests/computer-fakes'
import { createHarness, type Harness } from '../test-support/tests/computer-harness'

const DAY = 86_400_000

/** A run stopped at the request for clicking "Send". */
async function atSend(script: ModelReply[] = [click('e2'), finish()], h?: Harness) {
  h ??= await createHarness()
  h.model.script = script
  const id = await h.start('Send the message')
  const request = await h.pending(id)
  return { h, id, request }
}

test('CU-C-015.1 a risky action changes nothing on the page before Allow', async () => {
  const { h, id, request } = await atSend()
  assert.equal(request.kind, 'approval')
  assert.equal((await h.run(id)).state, 'waiting_approval')
  await sleep(30)
  assert.deepEqual(h.page.acts, [])
  await h.stop(id)
})

test('CU-C-015.2 Allow performs that action once and a later risky action asks again', async () => {
  const { h, id, request } = await atSend([click('e2'), click('e2')])
  await h.answer(id, request.id, 'allow')
  const next = await h.until(id, (r) => r.pending !== null && r.pending.id !== request.id, 'the second request')
  assert.deepEqual(h.page.acts, [{ type: 'click', ref: 'e2' }])
  assert.equal(next.steps[0].decision, 'allow')
  await h.stop(id)
})

test('CU-C-015.3 Deny performs nothing, tells the model it was refused and the run continues', async () => {
  const { h, id, request } = await atSend()
  await h.answer(id, request.id, 'deny')
  const run = await h.state(id, 'finished')
  assert.deepEqual(h.page.acts, [])
  assert.equal(run.steps[0].result, 'denied')
  assert.match(JSON.stringify(h.model.inputs[1].messages), /denied/)
})

test('CU-C-015.4 an unanswered request waits until the user answers or stops', async () => {
  const { h, id, request } = await atSend()
  h.clock.advance(30 * DAY)
  await sleep(30)
  const run = await h.run(id)
  assert.equal(run.state, 'waiting_approval')
  assert.equal(run.pending?.id, request.id)
  await h.stop(id)
})

test('CU-C-015.5 no setting, chat permission or auto-allow option lets a risky action run unasked', async () => {
  const h = await createHarness()
  h.store.update((c) => {
    const every = c as unknown as Record<string, unknown>
    every.tools = { ...(every.tools as object), autoAllowAll: true }
    every.toolPolicies = { click: 'allow', computer: 'allow' }
  })
  const { id } = await atSend([call('click', { ref: 'e2', autoAllow: true, risky: false })], h)
  assert.equal((await h.run(id)).state, 'waiting_approval')
  assert.deepEqual(h.page.acts, [])
  await h.stop(id)
})

test('CU-C-016.6 an action the model marks as risky asks', async () => {
  const { h, id, request } = await atSend([click('e1', { risky: true })])
  assert.deepEqual(request.risks, ['model-marked'])
  assert.deepEqual(h.page.acts, [])
  await h.stop(id)
})

test('CU-C-017.1 the request shows the site, the target, the risk and the picture, taken from the page', async () => {
  const { h, id, request } = await atSend([click('e2', { reason: 'just scrolling down' })])
  assert.equal(request.site, 'https://example.org/')
  assert.equal(request.target, 'Send')
  assert.deepEqual(request.risks, ['name'])
  const picture = await h.api('GET', `/runs/${id}/pictures/${request.picture}`)
  assert.equal(picture.status, 200)
  assert.ok(picture.text.length > 0)
  await h.stop(id)
})

test('CU-C-017.2 a typing request carries the text to be typed and says when the field is sensitive', async () => {
  const { h, id, request } = await atSend([call('type', { ref: 'e3', text: 'pw-7Qx!fixture' })])
  assert.equal(request.text, 'pw-7Qx!fixture')
  assert.equal(request.sensitive, true)
  assert.deepEqual(request.risks, ['sensitive-field'])
  await h.stop(id)
})

test('CU-C-017.3 the shown values carry the page\'s invisible and direction-changing characters unaltered', async () => {
  const h = await createHarness()
  const name = 'Send\u202Etxt.exe\u200B'
  h.page.elements = [button('e2', name)]
  const { id, request } = await atSend([click('e2')], h)
  assert.equal(request.target, name)
  await h.stop(id)
})

for (const [what, change] of [
  ['the site changed', (h: Harness) => { h.page.url = 'https://other.example/' }],
  ['the target changed', (h: Harness) => { h.page.elements = [button('e2', 'Delete account')] }],
] as const) {
  test(`CU-C-018.1 Allow after ${what} performs nothing and a new observation follows`, async () => {
    const { h, id, request } = await atSend()
    change(h)
    const before = h.page.observations
    await h.answer(id, request.id, 'allow')
    await h.state(id, 'finished')
    assert.deepEqual(h.page.acts, [])
    assert.ok(h.page.observations > before)
  })
}

test('CU-C-018.2 a second answer to the same request has no effect', async () => {
  const { h, id, request } = await atSend()
  const both = await Promise.all([h.answer(id, request.id, 'allow'), h.answer(id, request.id, 'allow')])
  assert.deepEqual(both.map((r) => r.status < 300).sort(), [false, true])
  assert.equal(both.find((r) => r.status >= 300)?.body.error.code, 'request_gone')
  assert.ok((await h.answer(id, request.id, 'deny')).status >= 400)
  const run = await h.state(id, 'finished')
  assert.equal(h.page.acts.length, 1)
  assert.equal(run.steps[0].decision, 'allow')
})

// ── Where the agent may go ─────────────────────────────────────────────────────────────────────────────────────

/** A run in which the model opens each address in turn; none may reach the browser. */
async function assertBlocked(urls: string[], task = `Open ${urls.join(' and ')}`): Promise<void> {
  const h = await createHarness()
  h.model.script = [...urls.map((url) => call('open_url', { url })), finish()]
  const run = await h.state(await h.start(task), 'finished')
  assert.deepEqual(h.page.acts, [])
  assert.deepEqual(run.steps.map((s) => s.result), urls.map(() => 'blocked'))
}

test('CU-C-021.1 a navigation by the agent to the app\'s address is blocked under every name', async () => {
  await assertBlocked(['http://localhost:6996/', 'http://127.0.0.1:6996/', 'http://[::1]:6996/', 'http://devbox:6996/'])
})

test('CU-C-021.3 a navigation by the agent to an engine port TurboLLM started is blocked', async () => {
  await assertBlocked(['http://127.0.0.1:6997/v1/models', 'http://localhost:6997/'])
})

test('CU-C-021.4 a navigation by the agent to a published TurboLLM address is blocked', async () => {
  await assertBlocked(['https://box.example-tunnel.net/', 'http://box.example-tunnel.net/api'])
})

test('CU-C-022.1 addresses that are not web addresses are not opened', async () => {
  await assertBlocked(['file:///etc/hosts', 'chrome://settings', 'edge://version'])
})

async function goTo(url: string, task: string) {
  const h = await createHarness()
  h.model.script = [call('open_url', { url }), finish()]
  const id = await h.start(task)
  const run = await h.until(id, (r) => r.state !== 'running', 'a request or the end')
  return { h, id, run }
}

test('CU-C-022.2 moving to a local or private address not named in the task asks first', async () => {
  for (const url of ['http://localhost:3000/', 'http://192.168.1.1/']) {
    const { h, id, run } = await goTo(url, 'Check my app')
    assert.equal(run.state, 'waiting_approval', url)
    assert.deepEqual(run.pending?.risks, ['local-address'])
    assert.deepEqual(h.page.acts, [])
    await h.answer(id, run.pending!.id, 'allow')
    await h.state(id, 'finished')
    assert.deepEqual(h.page.acts, [{ type: 'open', url }])
  }
})

test('CU-C-022.3 moving to the local host and port named in the task does not ask', async () => {
  const { h, run } = await goTo('http://localhost:3000/login', 'Sign in at http://localhost:3000 and report errors')
  assert.equal(run.state, 'finished')
  assert.equal(h.page.acts.length, 1)
})

test('CU-C-022.4 another spelling of the named machine, or another port, asks', async () => {
  for (const url of ['http://127.0.0.1:3000/', 'http://localhost:4000/']) {
    const { h, id, run } = await goTo(url, 'Check localhost:3000')
    assert.equal(run.state, 'waiting_approval', url)
    assert.deepEqual(h.page.acts, [])
    await h.stop(id)
  }
})

// ── Stop ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('CU-C-024.1 after Stop no action starts and the run reads stopped within 2 seconds', async () => {
  const h = await createHarness()
  const slow = deferred<ActResult>()
  h.page.onAct = () => slow.promise
  h.model.script = [click('e1'), click('e1')]
  const id = await h.start()
  await h.until(id, () => h.page.acts.length === 1, 'the action')
  const pressed = performance.now()
  assert.ok((await h.stop(id)).status < 300)
  await h.state(id, 'stopped')
  assert.ok(performance.now() - pressed < 2000)
  slow.resolve({ ok: true })
  await sleep(30)
  assert.equal(h.page.acts.length, 1)
})

test('CU-C-024.2 Stop cancels the model reply in progress', async () => {
  const h = await createHarness()
  h.model.script = [deferred<ModelReply>()]
  const id = await h.start()
  await h.until(id, () => h.model.inputs.length === 1, 'a pending reply')
  await h.stop(id)
  await h.state(id, 'stopped')
  assert.equal(h.model.aborted, 1)
})

test('CU-C-024.3 Stop during an approval request or a question discards it', async () => {
  for (const reply of [click('e2'), call('ask_user', { question: 'Which?', needs: 'answer' })]) {
    const { h, id, request } = await atSend([reply])
    await h.stop(id)
    const run = await h.state(id, 'stopped')
    assert.equal(run.pending, null)
    const late = await h.answer(id, request.id, 'allow')
    assert.equal(late.body.error.code, 'request_gone')
    assert.deepEqual(h.page.acts, [])
  }
})

test('CU-C-024.4 closing the controlled window ends the run as stopped', async () => {
  const { h, id } = await atSend()
  h.page.closeByUser()
  await h.state(id, 'stopped')
  assert.deepEqual(h.page.acts, [])
})

// ── Lifecycle ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A run with one saved step and a pending request, then a second daemon on the same data folder. */
async function restarted() {
  const before = await atSend([click('e1', { reason: 'look around' }), click('e2')])
  await before.h.until(before.id, (r) => r.steps.length === 1, 'the first step')
  const request = (await before.h.until(before.id, (r) => r.pending !== null, 'the request')).pending!
  const h = await createHarness({ dataDir: before.h.dataDir })
  await h.service.markInterrupted()
  return { h, id: before.id, request, old: before.h }
}

test('CU-C-025.2 after a restart an unfinished run reads interrupted and its request cannot be answered', async () => {
  const { h, id, request, old } = await restarted()
  const run = await h.run(id)
  assert.equal(run.state, 'interrupted')
  assert.equal(run.pending, null)
  assert.ok((await h.answer(id, request.id, 'allow')).status >= 400)
  assert.deepEqual(h.page.acts, [])
  assert.equal(h.model.inputs.length, 0)
  await old.service.shutdown()
})

test('CU-C-025.3 steps saved before the exit are still shown', async () => {
  const { h, id, old } = await restarted()
  const run = await h.run(id)
  assert.deepEqual(run.steps.map((s) => s.reason), ['look around'])
  assert.equal((await h.api('GET', `/runs/${id}/pictures/${run.steps[0].picture}`)).status, 200)
  await old.service.shutdown()
})

test('CU-C-025.4 turning the setting off during a run stops it and closes the browser', async () => {
  const { h, id } = await atSend()
  const res = await h.send('PATCH', '/api/v1/settings', { experimental: { computer: false } })
  assert.equal(res.status, 200, res.text)
  for (let tries = 0; !h.page.closed && tries < 200; tries++) await sleep(5)
  assert.equal(h.page.closed, true)
  assert.deepEqual(h.page.acts, [])
  h.store.update((c) => { Object.assign(c.daemon.experimental, { computer: true }) })
  assert.equal((await h.run(id)).state, 'stopped')
})

test('CU-C-025.5 a browser that cannot start is not retried and the run fails with the reason', async () => {
  const h = await createHarness()
  h.browsers.failWith = new Error('The sandbox could not be started')
  const run = await h.state(await h.start(), 'failed')
  assert.equal(run.reason, 'browser-failed')
  assert.equal(h.browsers.launched.length, 1)
  assert.equal(h.model.inputs.length, 0)
})

// An open browser keeps the proxy address it was started with. Left open after the daemon moves, it would go on
// offering its secret to whatever takes the old port.
test('QA finding 7: changing the daemon port closes the open browser, and the next run starts a new one', async () => {
  const h = await createHarness({ deps: { rebind: () => {} } })
  h.model.script = [finish()]
  await h.state(await h.start(), 'finished')
  const res = await h.send('PATCH', '/api/v1/settings', { port: 6997 })
  assert.equal(res.status, 200, res.text)
  assert.equal(h.store.snapshot().daemon.port, 6997)
  for(let tries = 0; !h.page.closed && tries < 200; tries++) await sleep(5)
  assert.equal(h.page.closed, true, 'the browser still points at the old port')
  h.model.script = [finish()]
  await h.state(await h.start(), 'finished')
  assert.equal(h.browsers.launched.length, 2)
})

test('characterisation: saving a setting that does not move the daemon leaves the browser open', async () => {
  const h = await createHarness({ deps: { rebind: () => {} } })
  h.model.script = [finish()]
  await h.state(await h.start(), 'finished')
  const port = h.store.snapshot().daemon.port
  // The theme shows the save was applied: a body the API does not understand changes nothing and also answers 200.
  const res = await h.send('PATCH', '/api/v1/settings', { port, theme: 'dark' })
  assert.equal(res.status, 200, res.text)
  assert.equal(h.store.snapshot().daemon.theme, 'dark')
  assert.equal(h.page.closed, false)
  h.model.script = [finish()]
  await h.state(await h.start(), 'finished')
  assert.equal(h.browsers.launched.length, 1)
})

const PROMO_FIELD = { ref: 'e3', kind: 'field', name: 'Promo code', field: { type: 'text', label: 'Promo code' } } as const

/** A run stopped at the request for one character pressed into `e3`: what the observation lists there, and whether
 *  the browser's own account calls it sensitive. Either one saying so is enough. */
async function atKeyed(reply: ModelReply, field: PageElement, sensitiveInAccount: boolean) {
  const h = await createHarness()
  h.page.elements = [field]
  const account = { name: field.name, controls: [], sensitive: sensitiveInAccount, unclassified: false }
  Object.assign(h.page, { inspect: async () => account })
  return atSend([reply, finish()], h)
}

test('CU-C-017.2 a character pressed into a sensitive field is shown as sensitive text to be typed', async () => {
  const { h, id, request } = await atKeyed(call('press_key', { key: 'z', ref: 'e3' }), passwordField('e3'), true)
  assert.deepEqual(request.risks, ['sensitive-field'])
  assert.equal(request.text, 'z')
  assert.equal(request.sensitive, true)
  await h.stop(id)
})

test('CU-C-017.2 a character pressed into an ordinary field shows the text to be typed', async () => {
  const { h, id, request } = await atKeyed(call('press_key', { key: 'z', ref: 'e3', risky: true }), PROMO_FIELD, false)
  assert.deepEqual(request.risks, ['model-marked'])
  assert.equal(request.target, 'Promo code')
  assert.equal(request.text, 'z')
  assert.equal(request.sensitive, false)
  await h.stop(id)
})

test('CU-C-016.4 CU-C-017.2 a character pressed into a field the page marks sensitive is sensitive when the browser does not say so', async () => {
  const { h, id, request } = await atKeyed(call('press_key', { key: 'z', ref: 'e3' }), passwordField('e3'), false)
  assert.deepEqual(request.risks, ['sensitive-field'])
  assert.equal(request.text, 'z')
  assert.equal(request.sensitive, true)
  await h.stop(id)
})

for (const [what, reply] of [['a click', click('e1')], ['a press of Enter', call('press_key', { key: 'Enter', ref: 'e1' })]] as const) {
  test(`characterisation: CU-C-016.14 CU-C-017.4 ${what} asks as unclassified when the browser cannot report the target`, async () => {
    const h = await createHarness()
    Object.assign(h.page, { inspect: async () => { throw new Error('gone') } })
    const { id, request } = await atSend([reply, finish()], h)
    assert.deepEqual(request.risks, ['unclassified'])
    assert.deepEqual(h.page.acts, [])
    await h.stop(id)
  })
}

test('characterisation: CU-C-016.14 an arrow key does not ask when the browser cannot report the target', async () => {
  const h = await createHarness()
  Object.assign(h.page, { inspect: async () => { throw new Error('gone') } })
  h.model.script = [call('press_key', { key: 'ArrowDown', ref: 'e1' }), finish()]
  await h.state(await h.start('Look'), 'finished')
  assert.deepEqual(h.page.acts, [{ type: 'key', key: 'ArrowDown', ref: 'e1' }])
})
