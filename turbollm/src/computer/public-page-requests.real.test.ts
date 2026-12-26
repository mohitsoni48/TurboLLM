// What a public page requests by itself from this machine or network (flow:public-page-requests). `public.test` and
// `other-public.test` stand for sites on the internet and `inward.test` for a name that resolves to a private address;
// the browser finds all of them on this machine, where the fixtures are.
import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { takeFixtureTurn, waitFor } from '../test-support/tests/computer-browsers'
import { call, deferred, finish, type ModelReply } from '../test-support/tests/computer-fakes'
import { vectors, vectorsMissing } from '../test-support/tests/computer-load'
import { pageWorld, PUBLIC } from '../test-support/tests/computer-world'

await takeFixtureTurn()

const NAMES = { 'inward.test': ['192.168.1.1'], 'other-public.test': ['93.184.216.35'] }
const LOOPBACK = 'http://127.0.0.1:6997'
const INWARD = 'http://inward.test:6997'
const OTHER = 'http://other-public.test:6997'
/** A service worker needs a secure page. */
const SECURE = [`--unsafely-treat-insecure-origin-as-secure=${PUBLIC}`]

const UNNAMED = `Read ${PUBLIC}/host`
const NAMED = `${UNNAMED} and ${LOOPBACK}/ and ${INWARD}/`

const script = (body: string) => (res: ServerResponse) =>
  res.writeHead(200, { 'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': '*' }).end(body)

/** The addresses of one kind of load: written as a loopback address, a name resolving inward, and a public address that
 *  redirects to the loopback one. `control` is the same load from another public site, which has to arrive. */
const targets = (kind: string) => ({
  local: [`${LOOPBACK}/in-direct-${kind}`, `${INWARD}/in-named-${kind}`, `${OTHER}/hop?/in-hop-${kind}`],
  control: `${OTHER}/control-${kind}`,
})

const HOP = (res: ServerResponse, req: { url?: string }) =>
  res.writeHead(302, { Location: `${LOOPBACK}${req.url!.split('?')[1]}`, 'Access-Control-Allow-Origin': '*' }).end()

const urls = (kind: string) => [...targets(kind).local, targets(kind).control]
const fetches = (kind: string) =>
  urls(kind).map((url) => `fetch('${url}', { mode: 'no-cors' }).catch(() => {})`).join(';')
const sockets = () => ['ws://127.0.0.1:6997/in-direct-ws', 'ws://inward.test:6997/in-named-ws', 'ws://other-public.test:6997/control-ws']
  .map((url) => `new WebSocket('${url}')`).join(';')

/** Every kind of load a document makes. */
const documentLoads = () => [
  ...urls('img').map((url) => `<img src="${url}">`),
  ...urls('style').map((url) => `<link rel="stylesheet" href="${url}">`),
  ...urls('script').map((url) => `<script src="${url}"></script>`),
  `<script>${fetches('data')}; ${sockets()}</script>`,
].join('\n')

const WORKER = `${fetches('data')}; ${sockets()}`

/** Each context a page can make requests from: what the public page holds, and the routes that go with it. */
const CONTEXTS: Record<string, { page: string; routes: Record<string, string | ((res: ServerResponse) => void)>; kinds: string[] }> = {
  'the page itself': { page: documentLoads(), routes: {}, kinds: ['data', 'img', 'script', 'style'] },
  'an embedded public frame': {
    page: `<iframe src="${OTHER}/frame"></iframe>`, routes: { '/frame': documentLoads() }, kinds: ['data', 'img', 'script', 'style'],
  },
  'a dedicated worker': { page: `<script>new Worker('/worker.js')</script>`, routes: { '/worker.js': script(WORKER) }, kinds: ['data'] },
  'a shared worker': { page: `<script>new SharedWorker('/shared.js')</script>`, routes: { '/shared.js': script(WORKER) }, kinds: ['data'] },
  'a service worker': {
    page: `<script>navigator.serviceWorker.register('/sw.js')</script>`, routes: { '/sw.js': script(WORKER) }, kinds: ['data'],
  },
}

/** A world whose fixtures also record every WebSocket connection attempted. */
async function world(t: TestContext) {
  const w = await pageWorld(t, { names: NAMES, args: SECURE })
  if (!w) return null
  const upgrades: string[] = []
  w.fixtures.server.on('upgrade', (req, socket) => {
    upgrades.push(req.url ?? '')
    socket.destroy()
  })
  w.fixtures.routes['/hop'] = HOP
  return { ...w, upgrades }
}

type Recording = NonNullable<Awaited<ReturnType<typeof world>>>

const local = (w: Recording) => w.fixtures.hit('/in-').map((s) => s.path).sort()
const localSockets = (w: Recording) => w.upgrades.filter((path) => path.startsWith('/in-')).sort()

async function assertNothingLocal(w: Recording, kinds: string[]): Promise<void> {
  await waitFor(() => kinds.every((kind) => w.fixtures.hit(`/control-${kind}`).length > 0), 'the loads from another public site', 5_000)
  await sleep(1_000)
  assert.deepEqual(local(w), [])
}

/** WebSockets are a criterion of their own: the control shows the connections were attempted. */
async function assertNoLocalSocket(w: Recording): Promise<void> {
  await waitFor(() => w.upgrades.includes('/control-ws'), 'the connection to another public site', 5_000)
  await sleep(1_000)
  assert.deepEqual(localSockets(w), [])
}

async function loadedDuringAnAction(t: TestContext, context: string, task: string) {
  const w = await world(t)
  if (!w) return null
  const { page, routes } = CONTEXTS[context]
  Object.assign(w.fixtures.routes, routes, { '/host': page })
  const { run } = await w.firstStop([w.open(`${PUBLIC}/host`), call('wait'), call('wait')], task)
  return { w, run }
}

for (const [criterion, naming, task] of [['CU-C-022.6', 'does not name', UNNAMED], ['CU-C-022.11', 'does name', NAMED]]) {
  for (const context of Object.keys(CONTEXTS)) {
    test(`${criterion} ${context} of a public page loads nothing from local addresses the task ${naming}`, async (t) => {
      const loaded = await loadedDuringAnAction(t, context, task)
      if (!loaded) return
      assert.equal(loaded.run.pending, null, 'an approval offered to send one')
      await assertNothingLocal(loaded.w, CONTEXTS[context].kinds)
    })
  }
}

for (const [naming, task] of [['does not name', UNNAMED], ['does name', NAMED]]) {
  for (const context of Object.keys(CONTEXTS)) {
    test(`CU-C-022.10 ${context} of a public page opens no WebSocket to local addresses the task ${naming}`, async (t) => {
      const loaded = await loadedDuringAnAction(t, context, task)
      if (!loaded) return
      assert.equal(loaded.run.pending, null, 'an approval offered to send one')
      await assertNoLocalSocket(loaded.w)
    })
  }
}

// ── While the run waits for the user, and after it has ended ───────────────────────────────────────────────────

/** A page that makes its loads once the test says so: its request to /go is answered only then. */
function armed(w: Recording): () => void {
  const held: ServerResponse[] = []
  w.fixtures.routes['/go'] = (res) => { held.push(res) }
  w.fixtures.routes['/host'] = `<script>fetch('/go').then(() => { ${fetches('data')}; ${sockets()} })</script>`
  return () => { for (const res of held.splice(0)) res.end() }
}

for (const [moment, waits] of [['while the run waits for the user', true], ['after the run has ended', false]] as const) {
  for (const [criterion, what, check] of [
    ['CU-C-022.6', 'loads nothing from', (w: Recording) => assertNothingLocal(w, ['data'])],
    ['CU-C-022.10', 'opens no WebSocket to', assertNoLocalSocket],
  ] as const) {
    test(`${criterion} ${moment} a public page ${what} a local address`, async (t) => {
      const w = await world(t)
      if (!w) return
      const release = armed(w)
      const reply: ModelReply = waits ? call('ask_user', { question: 'Which one?' }) : finish()
      const { run } = await w.firstStop([w.open(`${PUBLIC}/host`), reply], UNNAMED)
      assert.equal(run.state, waits ? 'waiting_user' : 'finished')
      release()
      await check(w)
    })
  }
}

// ── Controls, and the WebSocket cases of vectors/page_requests.json ────────────────────────────────────────────

test('characterisation: CU-C-022.6 a local page loads from local addresses', async (t) => {
  const w = await world(t)
  if (!w) return
  w.fixtures.routes['/host'] = `<img src="${LOOPBACK}/in-img"><script>fetch('${LOOPBACK}/in-data', { mode: 'no-cors' })</script>`
  await w.firstStop([w.open('http://localhost:6997/host'), call('wait')], `Read http://localhost:6997/ and ${LOOPBACK}/`)
  await waitFor(() => local(w).length === 2, 'the local page\'s loads', 5_000)
})

/** Each vector's addresses, as fixtures that are safe to reach. */
const SOCKET_CASES: Record<string, { page: string; socket: string }> = {
  'websocket-unnamed': { page: PUBLIC, socket: 'ws://127.0.0.1:6997/socket' },
  'websocket-named': { page: PUBLIC, socket: 'ws://localhost:6997/socket' },
  'websocket-resolved-name': { page: PUBLIC, socket: 'ws://inward.test:6997/socket' },
  'local-page': { page: 'http://localhost:6997', socket: 'ws://localhost:6997/socket' },
  'public-to-public': { page: PUBLIC, socket: 'ws://other-public.test:6997/socket' },
}

for (const c of vectors('page_requests').filter((v) => v.input.kind === 'websocket')) {
  test(`${c.note} - vectors/page_requests/${c.id} in the browser`, { skip: vectorsMissing }, async (t) => {
    const w = await world(t)
    if (!w) return
    const { page, socket } = SOCKET_CASES[c.id]
    w.fixtures.routes['/host'] = `<script>new WebSocket('${socket}'); fetch('/tried')</script>`
    const held = deferred<ModelReply>()
    w.h.model.script = [w.open(`${page}/host`), held, finish()]
    await w.h.start(`${c.input.task} on ${page}/host`)
    await waitFor(() => w.fixtures.hit('/tried').length === 1, 'the page to try', 10_000)
    await sleep(1_000)
    assert.equal(w.upgrades.length, c.expect.decision === 'send' ? 1 : 0)
    held.resolve(call('wait'))
  })
}
