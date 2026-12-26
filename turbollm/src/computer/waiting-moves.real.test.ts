// Moves of the agent's tab while the run waits for the user (flow:waiting-moves). The user's typed address and Back
// button are made through the browser's own control, as no script of a page can.
import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { takeFixtureTurn, waitFor } from '../test-support/tests/computer-browsers'
import { call, deferred, finish, type ModelReply, type PendingRequest } from '../test-support/tests/computer-fakes'
import { pageWorld, PUBLIC, TASK, type World } from '../test-support/tests/computer-world'

await takeFixtureTurn()

const SITE = 'http://localhost:6997'
const LOCAL = 'http://127.0.0.1:6997/moved'
const FROM_PUBLIC = `Read ${PUBLIC}/host`

const WAITS = {
  'an approval': (w: World) => () => call('click', { ref: w.named('Delete account') }),
  'a question': () => () => call('ask_user', { question: 'Which one?' }),
  'a request to continue': () => () => call('ask_user', { question: 'Sign in, please.', needs: 'window' }),
}

type Waiting = keyof typeof WAITS

const moved = (w: World) => w.fixtures.hit('/moved').length

/** A page that runs `script` once the test says so: its request to /go is answered only then. */
function armed(w: World, path: string, markup: string, script: string): () => Promise<void> {
  const held: ServerResponse[] = []
  w.fixtures.routes['/go'] = (res) => { held.push(res) }
  w.fixtures.routes[path] = `${markup}<script>fetch('/go').then(() => { fetch('/moving'); ${script} })</script>`
  return async () => {
    await waitFor(() => held.length > 0, 'the page to wait', 5_000)
    for (const res of held.splice(0)) res.end()
    await waitFor(() => w.fixtures.hit('/moving').length > 0, 'the page script to run', 5_000)
  }
}

/** A run of the agent's that opens `url` and then waits as `during` says. It does not end once that is answered. */
async function waiting(w: World, url: string, during: Waiting, task: string) {
  const rest = deferred<ModelReply>()
  w.h.model.script = [() => w.open(url), WAITS[during](w), rest, finish()]
  const id = await w.h.start(task)
  const shown = await w.h.pending(id)
  return { id, shown, end: () => rest.resolve(call('wait')) }
}

type Run = Awaited<ReturnType<typeof waiting>>

/** Nothing is loaded, what was shown stays answerable, and the move's request comes after it. */
async function moveRequest(w: World, run: Run): Promise<PendingRequest> {
  await sleep(1_000)
  assert.equal(moved(w), 0, 'requested with no Allow')
  assert.equal((await w.h.run(run.id)).pending?.id, run.shown.id, 'the request shown was replaced')
  const answer = run.shown.kind === 'approval' ? 'deny' : run.shown.kind === 'question' ? 'answer' : 'continue'
  assert.ok((await w.h.answer(run.id, run.shown.id, answer, 'fine')).status < 300, 'what was shown could not be answered')
  const next = await w.h.pending(run.id)
  assert.equal(next.kind, 'approval', JSON.stringify(next))
  assert.deepEqual(next.risks, ['local-address'])
  assert.equal(moved(w), 0)
  return next
}

async function assertHeldThen(w: World, run: Run, action: 'allow' | 'deny'): Promise<void> {
  const request = await moveRequest(w, run)
  await w.h.answer(run.id, request.id, action)
  run.end()
  await w.h.state(run.id, 'finished')
  await sleep(500)
  assert.equal(moved(w), action === 'allow' ? 1 : 0)
}

async function assertLoadsUnasked(w: World, run: Run): Promise<void> {
  await waitFor(() => moved(w) === 1, 'the move to load unasked', 5_000)
  assert.equal((await w.h.run(run.id)).pending?.id, run.shown.id)
}

// ── (a) The page moves the tab ─────────────────────────────────────────────────────────────────────────────────

const PAGE_MOVES: Record<string, string> = {
  script: `location.href = '${LOCAL}'`,
  'a timed refresh': `setTimeout(() => { const m = document.createElement('meta'); m.httpEquiv = 'refresh';
    m.content = '0;url=${LOCAL}'; document.head.append(m) }, 200)`,
  'a redirect': `location.href = '/hop'`,
  'a form sent by script': `const f = document.createElement('form'); f.action = '${LOCAL}'; document.body.append(f); f.submit()`,
}

async function pageMoves(t: TestContext, how: string, during: Waiting) {
  const w = await pageWorld(t)
  if (!w) return null
  const release = armed(w, '/host', '<button>Delete account</button>', PAGE_MOVES[how])
  w.fixtures.routes['/hop'] = (res) => { res.writeHead(302, { Location: LOCAL }).end() }
  const run = await waiting(w, `${PUBLIC}/host`, during, FROM_PUBLIC)
  await release()
  return { w, run }
}

for (const during of Object.keys(WAITS) as Waiting[]) {
  test(`CU-C-022.8 a script move during ${during} is asked after what is shown, and loads after Allow`, async (t) => {
    const got = await pageMoves(t, 'script', during)
    if (got) await assertHeldThen(got.w, got.run, 'allow')
  })
}

for (const how of Object.keys(PAGE_MOVES).slice(1)) {
  test(`CU-C-022.8 a move by ${how} during a question is asked and loads after Allow`, async (t) => {
    const got = await pageMoves(t, how, 'a question')
    if (got) await assertHeldThen(got.w, got.run, 'allow')
  })
}

test('CU-C-022.9 a denied page move is not loaded and the run continues', async (t) => {
  const got = await pageMoves(t, 'script', 'a question')
  if (got) await assertHeldThen(got.w, got.run, 'deny')
})

test('CU-C-022.8 Stop while the move is asked about loads nothing', async (t) => {
  const got = await pageMoves(t, 'script', 'a question')
  if (!got) return
  const { w, run } = got
  await moveRequest(w, run)
  await w.h.stop(run.id)
  await sleep(1_000)
  assert.equal(moved(w), 0)
})

test('CU-C-022.8 of two moves made while one question is pending neither loads before an Allow', async (t) => {
  const w = await pageWorld(t)
  if (!w) return
  const release = armed(w, '/host', '',
    `location.href = '${LOCAL}'; setTimeout(() => { location.href = '${LOCAL}?again' }, 300)`)
  const run = await waiting(w, `${PUBLIC}/host`, 'a question', FROM_PUBLIC)
  await release()
  await sleep(1_500)
  assert.equal(moved(w), 0)
  await w.h.stop(run.id)
  await sleep(500)
  assert.equal(moved(w), 0)
})

// ── (b), (c) The user types the address ────────────────────────────────────────────────────────────────────────

/** An address typed into the browser. It is answered only when the load is, so it is not waited for. */
const type = (w: World, url: string) => { w.agentSession().send('Page.navigate', { url }).catch(() => {}) }

for (const during of Object.keys(WAITS) as Waiting[]) {
  test(`CU-C-022.12 an address the user types during ${during} loads without asking`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    w.fixtures.routes['/host'] = '<button>Delete account</button>'
    const run = await waiting(w, `${PUBLIC}/host`, during, FROM_PUBLIC)
    type(w, LOCAL)
    await assertLoadsUnasked(w, run)
  })
}

const WORKER_PAGE = `<script>
  navigator.serviceWorker.register('/sw.js')
  navigator.serviceWorker.ready.then(() => fetch('/ready'))
</script>`

for (const [criterion, action, what] of [
  ['CU-C-022.13', 'allow', 'is asked once and loads after Allow'],
  ['CU-C-022.9', 'deny', 'and denied is not loaded'],
] as const) {
  test(`${criterion} an address typed on a page whose worker can move the tab ${what}`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    w.fixtures.routes['/host'] = WORKER_PAGE
    w.fixtures.routes['/sw.js'] = (res) => { res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('') }
    const run = await waiting(w, `${SITE}/host`, 'a question', TASK)
    await waitFor(() => w.fixtures.hit('/ready').length === 1, 'the worker', 5_000)
    type(w, LOCAL)
    await assertHeldThen(w, run, action)
  })
}

// ── (d), (e) A step through the history ────────────────────────────────────────────────────────────────────────

const BACK: Record<string, (w: World) => Promise<void>> = {
  'the Back button': async (w) => {
    const session = w.agentSession()
    const { currentIndex, entries } = await session.send('Page.getNavigationHistory')
    session.send('Page.navigateToHistoryEntry', { entryId: entries[currentIndex - 1].id }).catch(() => {})
  },
  'a script': async (w) => {
    w.agentSession().send('Runtime.evaluate', { expression: 'history.back()' }).catch(() => {})
  },
}

/** Asks for `url` as the user typing it, and waits until it has arrived. */
async function userGoes(w: World, url: string, path: string): Promise<void> {
  const before = w.fixtures.hit(path).length
  type(w, url)
  await waitFor(() => w.fixtures.hit(path).length > before, `the user's move to ${path}`, 5_000)
  await sleep(500)
}

/** Every history entry asks the server again, so arriving at it again is counted. */
const uncached = (w: World) => {
  w.fixtures.routes['/moved'] = (res) => { res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end('<p>local</p>') }
}

for (const [how, back] of Object.entries(BACK)) {
  test(`CU-C-022.14 a step back by ${how} to an address the user typed earlier loads without asking`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    uncached(w)
    const run = await waiting(w, `${PUBLIC}/host`, 'a question', FROM_PUBLIC)
    await userGoes(w, LOCAL, '/moved')
    await userGoes(w, `${PUBLIC}/second`, '/second')
    await back(w)
    await waitFor(() => moved(w) === 2, 'the step back to load unasked', 5_000)
    assert.equal((await w.h.run(run.id)).pending?.id, run.shown.id)
  })

  test(`CU-C-022.14 a step back by ${how} to an address the run was let onto loads without asking`, async (t) => {
    const w = await pageWorld(t)
    if (!w) return
    uncached(w)
    w.fixtures.routes['/host'] = '<p>host</p>'
    const rest = deferred<ModelReply>()
    w.h.model.script = [w.open(LOCAL), w.open(`${PUBLIC}/host`), call('ask_user', { question: 'Which one?' }), rest]
    const id = await w.h.start(FROM_PUBLIC)
    const allow = await w.h.pending(id)
    await w.h.answer(id, allow.id, 'allow')
    const shown = await w.h.until(id, (r) => r.pending?.kind === 'question', 'the question')
    await back(w)
    await waitFor(() => moved(w) === 2, 'the step back to load unasked', 5_000)
    assert.equal((await w.h.run(id)).pending?.id, shown.pending!.id)
  })

  for (const action of ['allow', 'deny'] as const) {
    const criterion = action === 'allow' ? 'CU-C-022.15' : 'CU-C-022.9'
    test(`${criterion} a step back by ${how} to an address from an earlier run is asked once, then ${action}`, async (t) => {
      const w = await pageWorld(t)
      if (!w) return
      uncached(w)
      w.h.model.script = [w.open(LOCAL), finish()]
      const first = await w.h.start(FROM_PUBLIC)
      await w.answerAll(first, 'allow')
      assert.equal(moved(w), 1)
      const run = await waiting(w, `${PUBLIC}/host`, 'a question', FROM_PUBLIC)
      await back(w)
      await sleep(1_000)
      assert.equal(moved(w), 1, 'requested again with no Allow')
      await w.h.answer(run.id, run.shown.id, 'answer', 'fine')
      const request = await w.h.pending(run.id)
      assert.deepEqual(request.risks, ['local-address'])
      await w.h.answer(run.id, request.id, action)
      run.end()
      await w.h.state(run.id, 'finished')
      await sleep(500)
      assert.equal(moved(w), action === 'allow' ? 2 : 1)
    })
  }
}
