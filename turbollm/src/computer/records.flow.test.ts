// Saved runs, deleting them, and what must never be saved or sent.
import assert from 'node:assert/strict'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Deps } from '../deps'
import { RequestLog } from '../observability/request-log'
import type { ModelReply } from '../test-support/tests/computer-fakes'
import { button, call, click, deferred, finish, passwordField } from '../test-support/tests/computer-fakes'
import { createHarness, fakeManager, savedText, type Harness } from '../test-support/tests/computer-harness'
import { loadComputer } from '../test-support/tests/computer-load'

const DAY = 86_400_000
const SECRET = 'pw-7Qx!fixture'

const runDir = (h: Harness, id: string) => join(h.dataDir, 'computer', 'runs', id)

async function finishedRun(h: Harness, task: string): Promise<string> {
  h.model.script = [click('e1', { reason: `for ${task}` }), finish(`did ${task}`)]
  const id = await h.start(task)
  await h.state(id, 'finished')
  return id
}

const list = async (h: Harness) => (await h.api('GET', '/runs')).body.runs as Record<string, unknown>[]

test('CU-C-026.1 the past-run list shows task, state, model and date, newest first', async () => {
  const h = await createHarness()
  const older = await finishedRun(h, 'older')
  const startedOlder = h.clock.now()
  h.clock.advance(DAY)
  const newer = await finishedRun(h, 'newer')
  const runs = await list(h)
  assert.deepEqual(runs.map((r) => r.id), [newer, older])
  assert.deepEqual(
    { task: runs[1].task, state: runs[1].state, model: runs[1].model, startedAt: runs[1].startedAt },
    { task: 'older', state: 'finished', model: 'Fixture Model', startedAt: startedOlder },
  )
})

test('CU-C-026.2 a past run gives every step, approval decision and picture in order', async () => {
  const h = await createHarness()
  h.model.script = [click('e1', { reason: 'one' }), click('e2', { reason: 'two' }), finish()]
  const id = await h.start('two steps')
  await h.answer(id, (await h.pending(id)).id, 'deny')
  await h.state(id, 'finished')
  await h.service.shutdown()
  const later = await createHarness({ dataDir: h.dataDir })
  const run = await later.run(id)
  assert.deepEqual(run.steps.map((s) => [s.n, s.reason, s.result, s.decision ?? null]), [[1, 'one', 'done', null], [2, 'two', 'denied', 'deny']])
  for (const step of run.steps) assert.equal((await later.api('GET', `/runs/${id}/pictures/${step.picture}`)).status, 200)
})

test('CU-C-026.3 a run is not removed by age or count', async () => {
  const h = await createHarness()
  const first = await finishedRun(h, 'first')
  for (let i = 0; i < 60; i++) await finishedRun(h, `run ${i}`)
  h.clock.advance(3650 * DAY)
  await h.service.shutdown()
  const later = await createHarness({ dataDir: h.dataDir })
  await later.service.markInterrupted()
  assert.equal((await list(later)).length, 61)
  assert.equal((await later.run(first)).steps.length, 1)
})

test('CU-C-026.4 if a step cannot be saved the run fails with no further action', async () => {
  const h = await createHarness()
  const held = deferred<ModelReply>()
  h.model.script = [held, click('e1'), click('e1')]
  const id = await h.start()
  await h.until(id, () => h.model.inputs.length === 1, 'a pending reply')
  assert.ok(existsSync(runDir(h, id)), 'the run has a folder of its own')
  rmSync(runDir(h, id), { recursive: true, force: true })
  writeFileSync(runDir(h, id), 'not a folder')
  held.resolve(click('e1'))
  const run = await h.state(id, 'failed')
  assert.equal(run.reason, 'save-failed')
  await sleep(30)
  assert.ok(h.page.acts.length <= 1, `${h.page.acts.length} actions were performed`)
})

test('CU-C-027.1 deleting a run removes its record and pictures from disk', async () => {
  const h = await createHarness()
  const id = await finishedRun(h, 'to delete')
  const kept = await finishedRun(h, 'to keep')
  assert.ok(existsSync(runDir(h, id)))
  assert.ok((await h.api('DELETE', `/runs/${id}`)).status < 300)
  assert.equal(existsSync(runDir(h, id)), false)
  assert.deepEqual((await list(h)).map((r) => r.id), [kept])
  assert.ok(!savedText(h.dataDir).includes('to delete'))
})

async function twoEndedOneActive() {
  const h = await createHarness()
  const ended = [await finishedRun(h, 'a'), await finishedRun(h, 'b')]
  h.model.script = [click('e2')]
  const active = await h.start('active')
  await h.pending(active)
  return { h, ended, active }
}

test('CU-C-027.2 Delete all removes every ended run and its pictures', async () => {
  const { h, ended, active } = await twoEndedOneActive()
  assert.ok((await h.api('DELETE', '/runs')).status < 300)
  for (const id of ended) assert.equal(existsSync(runDir(h, id)), false)
  assert.deepEqual((await list(h)).map((r) => r.id), [active])
  await h.stop(active)
})

test('CU-C-027.3 an active run cannot be deleted', async () => {
  const { h, active } = await twoEndedOneActive()
  const res = await h.api('DELETE', `/runs/${active}`)
  assert.equal(res.status, 409)
  assert.equal(res.body.error.code, 'run_active')
  assert.ok(existsSync(runDir(h, active)))
  await h.stop(active)
})

// ── Privacy ────────────────────────────────────────────────────────────────────────────────────────────────────

function captureConsole(t: TestContext): () => string {
  const lines: unknown[] = []
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    t.mock.method(console, method, (...args: unknown[]) => { lines.push(args.map(String)) })
  }
  return () => JSON.stringify(lines)
}

test('CU-C-028.1 usage reports, the request log and the daemon log carry no task, address, page content or typed text', async (t) => {
  const logged = captureConsole(t)
  const reports: unknown[] = []
  const telemetry = new Proxy({}, { get: (_, name) => (...args: unknown[]) => { reports.push([String(name), args]) } })
  const requestLog = new RequestLog()
  const reply = (name: string, args: object) => ({
    choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }],
  })
  const replies = [reply('open_url', { url: 'https://MARK-ADDRESS.example/' }), reply('type', { ref: 'e4', text: 'MARK-TYPED' }), reply('finish', { answer: 'ok' })]
  const hosts: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    hosts.push(new URL(String(url)).host)
    return new Response(JSON.stringify(replies.shift()), { headers: { 'Content-Type': 'application/json' } })
  })
  const h = await createHarness({
    deps: {
      telemetry, requestLog,
      manager: fakeManager({ state: 'running', model: { key: 'm', name: 'm', ctx: 8192 } }, 'http://engine.invalid'),
      scanner: { get: () => undefined, list: () => [] },
    },
    ports: async (deps: Deps) => ({ model: (await loadComputer('agent-model')).createAgentModel(deps) }),
  })
  h.store.update((c) => { Object.assign(c, { requestLog: { enabled: true, captureBodies: true } }) })
  h.page.text = 'MARK-PAGE'
  h.page.elements = [{ ref: 'e4', kind: 'field', name: 'Comment', field: { type: 'text', label: 'Comment' } }]
  await h.state(await h.start('MARK-TASK'), 'finished')
  const everything = JSON.stringify([reports, requestLog.list()]) + logged()
  assert.doesNotMatch(everything, /mark-/i)
  assert.deepEqual([...new Set(hosts)], ['engine.invalid'])
})

/** A run that types the secret into the password field after it has already been written down elsewhere. */
async function secretRun() {
  const h = await createHarness()
  h.page.elements = [button('e1', 'Next page'), passwordField('e3')]
  h.model.script = [
    call('ask_user', { question: 'Password?', needs: 'answer', reason: 'need it' }),
    call('type', { ref: 'e3', text: SECRET, reason: 'sign in' }),
    click('e1', { reason: `typed ${SECRET} already` }),
    finish(`Signed in using ${SECRET}`),
  ]
  const id = await h.start(`Sign in with ${SECRET}`)
  await h.answer(id, (await h.pending(id)).id, 'answer', `The password is ${SECRET}`)
  const approval = await h.until(id, (r) => r.pending?.kind === 'approval', 'the typing request')
  await h.answer(id, approval.pending!.id, 'allow')
  const run = await h.state(id, 'finished')
  return { h, id, run }
}

test('CU-C-028.2 a value typed into a sensitive field is absent from the saved step record and the logs', async (t) => {
  const logged = captureConsole(t)
  const { h, run } = await secretRun()
  assert.deepEqual(h.page.acts[0], { type: 'type', ref: 'e3', text: SECRET })
  assert.ok(!JSON.stringify(run.steps).includes(SECRET))
  assert.ok(!savedText(h.dataDir).includes(SECRET))
  assert.ok(!logged().includes(SECRET))
})

test('CU-C-028.4 exact copies are removed from the saved task and answers, including ones saved before it was typed', async () => {
  const { h, run } = await secretRun()
  assert.ok(run.task.startsWith('Sign in with ') && !run.task.includes(SECRET), run.task)
  const later = await createHarness({ dataDir: h.dataDir })
  const saved = await later.api('GET', `/runs/${run.id}`)
  assert.ok(!saved.text.includes(SECRET))
  assert.ok(!(await later.api('GET', '/runs')).text.includes(SECRET))
})

test('CU-C-028.5 exact copies are removed from saved reasons and the final answer, including later ones', async () => {
  const { h, run } = await secretRun()
  assert.ok(run.answer?.startsWith('Signed in using ') && !run.answer.includes(SECRET), String(run.answer))
  assert.ok(run.steps.some((s) => s.reason.startsWith('typed ') && !s.reason.includes(SECRET)))
  assert.ok(!savedText(h.dataDir).includes(SECRET))
})

/** The browser's account of a focused password field, as the real one reports it. */
const PASSWORD_TARGET = { name: 'Password', controls: [], sensitive: true, unclassified: false }

const presses = (value: string) => [...value].map((key) => call('press_key', { key, ref: 'e3', reason: 'sign in' }))

/** A run whose password reaches the field one key press at a time, after and before it is written down elsewhere. */
async function keyedRun(secret: string, typing: ModelReply[] = presses(secret)) {
  const h = await createHarness()
  h.page.elements = [button('e1', 'Next page'), passwordField('e3')]
  Object.assign(h.page, { inspect: async () => PASSWORD_TARGET })
  h.model.script = [
    call('ask_user', { question: 'Password?', needs: 'answer', reason: `asking for ${secret}` }),
    ...typing,
    click('e1', { reason: `typed ${secret} already` }),
    finish(`Signed in using ${secret}`),
  ]
  const id = await h.start(`Sign in with ${secret}`)
  await h.answer(id, (await h.pending(id)).id, 'answer', `The password is ${secret}`)
  for (;;) {
    const run = await h.until(id, (r) => r.pending !== null || r.state !== 'running', 'a request or the end')
    if (!run.pending) return { h, run }
    await h.answer(id, run.pending.id, 'allow')
  }
}

test('CU-C-028.2 a password typed one character at a time is absent from the saved step record and the logs', async (t) => {
  const logged = captureConsole(t)
  const { h, run } = await keyedRun(SECRET)
  assert.equal(h.page.acts.filter((a) => a.type === 'key').length, SECRET.length)
  assert.ok(!JSON.stringify(run.steps).includes(SECRET), 'a step holds the password')
  assert.ok(!savedText(h.dataDir).includes(SECRET), 'the saved record holds the password')
  assert.ok(!logged().includes(SECRET))
})

test('CU-C-028.4 a password typed one character at a time is removed from the saved task and answers', async () => {
  const { run } = await keyedRun(SECRET)
  assert.ok(run.task.startsWith('Sign in with ') && !run.task.includes(SECRET), run.task)
  const answered = run.steps.find((s) => s.action === 'ask_user') as { answer?: string }
  assert.ok(answered.answer?.startsWith('The password is ') && !answered.answer.includes(SECRET), String(answered.answer))
})

test('CU-C-028.5 a password typed one character at a time is removed from saved reasons and the final answer', async () => {
  const { run } = await keyedRun(SECRET)
  assert.ok(run.answer?.startsWith('Signed in using ') && !run.answer.includes(SECRET), String(run.answer))
  for (const step of run.steps) assert.ok(!step.reason.includes(SECRET), step.reason)
})

test('CU-C-028.2 a passphrase with a space, typed one character at a time, is absent from the saved record', async () => {
  const secret = 'horse 9!battery'
  const { h } = await keyedRun(secret)
  assert.ok(!savedText(h.dataDir).includes(secret), 'the saved record holds the passphrase')
})

test('CU-C-028.2 CU-C-028.4 a password typed in part with type and finished key by key is absent from the saved record', async () => {
  const [start, rest] = ['pw-7Qx!f', 'Kv93#mZ']
  const typing = [call('type', { ref: 'e3', text: start, reason: 'start' }), ...presses(rest)]
  const { h, run } = await keyedRun(start + rest, typing)
  assert.ok(!run.task.includes(rest), run.task)
  assert.ok(!String(run.answer).includes(rest), String(run.answer))
  assert.ok(!savedText(h.dataDir).includes(rest), 'the saved record holds the rest of the password')
})
