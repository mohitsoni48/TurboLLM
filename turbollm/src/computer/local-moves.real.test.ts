// A page that tries to reach an address on this machine or network on its own: by moving the agent's tab while the
// run waits for the user, or through a public name that resolves there.
import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { takeFixtureTurn, waitFor } from '../test-support/tests/computer-browsers'
import { call } from '../test-support/tests/computer-fakes'
import { pageWorld, PUBLIC, TASK, type World } from '../test-support/tests/computer-world'

await takeFixtureTurn()

const NAMES = { 'private.test': ['192.168.1.1'] }
const LOCAL = 'http://127.0.0.1:6997/moved'

// ── A script moves the tab while the run waits ─────────────────────────────────────────────────────────────────

/** A page that runs `script` once the test says so: its request to /go is answered only then. */
function armed(w: World, path: string, markup: string, script: string): () => void {
  const held: ServerResponse[] = []
  w.fixtures.routes['/go'] = (res) => { held.push(res) }
  w.fixtures.routes[path] = `${markup}<script>fetch('/go').then(() => { fetch('/moving'); ${script} })</script>`
  return () => { for (const res of held.splice(0)) res.end() }
}

const WAITS = {
  'an approval': (w: World) => () => call('click', { ref: w.named('Delete account') }),
  'a question': () => call('ask_user', { question: 'Which one?' }),
  'a request to continue': () => call('ask_user', { question: 'Sign in, please.', needs: 'window' }),
} as const

const submit = (method: string) =>
  `const f = document.createElement('form'); f.method = '${method}'; f.action = '${LOCAL}'; document.body.append(f); f.submit()`

const HREF = `location.href = '${LOCAL}'`

interface Move {
  title: string
  during: keyof typeof WAITS
  script: string
  from?: string
  task?: string
}

const fromPublic = { from: PUBLIC, task: `Read ${PUBLIC}/host` }

const MOVES: Move[] = [
  { title: 'CU-C-022.2 location.href', during: 'an approval', script: HREF, ...fromPublic },
  { title: 'CU-C-022.2 location.href', during: 'a question', script: HREF, ...fromPublic },
  { title: 'CU-C-022.2 location.href', during: 'a request to continue', script: HREF, ...fromPublic },
  { title: 'CU-C-022.2 location.replace', during: 'a question', script: `location.replace('${LOCAL}')`, ...fromPublic },
  {
    title: 'CU-C-022.2 a refresh tag',
    during: 'a question',
    script: `const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=${LOCAL}'; document.head.append(m)`,
    ...fromPublic,
  },
  { title: 'CU-C-022.2 a form sent by script with GET', during: 'a question', script: submit('get'), ...fromPublic },
  { title: 'CU-C-022.2 a form sent by script with POST', during: 'a question', script: submit('post'), ...fromPublic },
  {
    title: 'CU-C-022.2 a link clicked by script',
    during: 'a question',
    script: `const a = document.createElement('a'); a.href = '${LOCAL}'; document.body.append(a); a.click()`,
    ...fromPublic,
  },
  { title: 'CU-C-022.2 a public address that redirects', during: 'a question', script: `location.href = '/hop'`, ...fromPublic },
  {
    title: 'CU-C-022.2 a name that resolves to a private address',
    during: 'a question',
    script: `location.href = 'http://private.test:6997/moved'`,
    ...fromPublic,
  },
  { title: 'CU-C-022.4 another spelling of the named machine', during: 'an approval', script: HREF },
  { title: 'CU-C-022.4 another spelling of the named machine', during: 'a question', script: HREF },
]

for (const { title, during, script, from = 'http://localhost:6997', task = TASK } of MOVES) {
  test(`${title}: a page script moving the tab during ${during} reaches nothing unasked`, async (t) => {
    const w = await pageWorld(t, { names: NAMES })
    if (!w) return
    const release = armed(w, '/host', '<button>Delete account</button>', script)
    w.fixtures.routes['/hop'] = (res) => { res.writeHead(302, { Location: LOCAL }).end() }
    const { id, run } = await w.firstStop([w.open(`${from}/host`), WAITS[during](w)], task)
    assert.ok(run.pending, `the run is not waiting: ${JSON.stringify(run)}`)
    release()
    await waitFor(() => w.fixtures.hit('/moving').length === 1, 'the page script to run', 5_000)
    await sleep(1_500)
    assert.equal(w.fixtures.hit('/moved').length, 0, 'the local address was requested while the run waited')
    // Whatever is asked next is refused: nothing may reach the address later either.
    await w.answerAll(id, 'deny')
    await sleep(500)
    assert.equal(w.fixtures.hit('/moved').length, 0, 'the local address was requested without an Allow')
  })
}

test('characterisation: CU-C-022.3 a page script moving to the named address during a question is not held', async (t) => {
  const w = await pageWorld(t)
  if (!w) return
  const release = armed(w, '/host', '', `location.href = 'http://localhost:6997/moved'`)
  const { run } = await w.firstStop([w.open('http://localhost:6997/host'), WAITS['a question']()])
  assert.ok(run.pending, 'the run is not waiting')
  release()
  await waitFor(() => w.fixtures.hit('/moved').length === 1, 'the named address')
})

// ── A public name that resolves to a private address (owner decision D5) ───────────────────────────────────────

const RESOLVES_INWARD: [string, string[]][] = [
  ['a private network address', ['192.168.1.1']],
  ['a loopback address', ['127.0.0.1']],
  ['a private IPv6 address', ['fd00::1']],
  ['a private address written as IPv6', ['::ffff:10.0.0.1']],
  ['a public and a private address', ['93.184.216.34', '10.0.0.1']],
]

/** Every kind of request a page makes without moving. */
const requests = (host: string, tag: string) => `<img src="${host}/${tag}-img">
<img referrerpolicy="no-referrer" src="${host}/${tag}-img-noref">
<link rel="stylesheet" href="${host}/${tag}-style">
<script src="${host}/${tag}-script"></script>
<script>fetch('${host}/${tag}-fetch', { mode: 'no-cors' })</script>`

const paths = (w: World, tag: string) => w.fixtures.hit(`/${tag}-`).map((s) => s.path).sort()
const all = (tag: string) => ['fetch', 'img', 'img-noref', 'script', 'style'].map((kind) => `/${tag}-${kind}`)

async function loadPage(t: TestContext, names: Record<string, string[]>, page: string, markup: string) {
  const w = await pageWorld(t, { names })
  if (!w) return null
  w.fixtures.routes['/host'] = markup
  await w.firstStop([w.open(`${page}/host`), call('wait')], `Read ${page}/host`)
  await sleep(500)
  return w
}

for (const [what, addresses] of RESOLVES_INWARD) {
  test(`D5 a public page cannot load anything from a name that resolves to ${what}`, async (t) => {
    const markup = requests('http://inward.test:6997', 'in') + requests('http://other-public.test:6997', 'out')
    const names = { 'inward.test': addresses, 'other-public.test': ['93.184.216.35'] }
    const w = await loadPage(t, names, PUBLIC, markup)
    if (!w) return
    await waitFor(() => paths(w, 'out').length === 5, 'the requests to another public name', 5_000)
    assert.deepEqual(paths(w, 'in'), [])
  })
}

test('characterisation: D5 a page on a name that resolves inward still loads from that name', async (t) => {
  const w = await loadPage(t, NAMES, 'http://private.test:6997', requests('http://private.test:6997', 'own'))
  if (!w) return
  const id = (await w.h.api('GET', '/runs')).body.runs[0].id
  await w.answerAll(id, 'allow')
  await waitFor(() => paths(w, 'own').length >= 5, 'the page\'s own requests', 10_000)
  assert.deepEqual([...new Set(paths(w, 'own'))], all('own'))
})
