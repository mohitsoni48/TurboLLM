// Moving to a name that looks public and resolves to this machine or network (flow:resolved-local-names). The browser
// finds every name on this machine, where the fixtures are. The rebinding tests run the daemon's own wiring, its
// proxy attached to the fixture listener, so that what the browser connects to is what the daemon resolved.
import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { hideDaemonBrowserWindows } from '../test-support/tests/browser-windows'
import { killBrowsers, serveFixtures, takeFixtureTurn, waitFor } from '../test-support/tests/computer-browsers'
import { call, finish, type InstalledBrowser, type ModelReply } from '../test-support/tests/computer-fakes'
import { createHarness } from '../test-support/tests/computer-harness'
import { loadComputer } from '../test-support/tests/computer-load'
import { pageWorld, PUBLIC, type World } from '../test-support/tests/computer-world'

await takeFixtureTurn()
hideDaemonBrowserWindows()

const NAMED_URL = 'http://inward.test:6997/moved'
const UNNAMED = `Read ${PUBLIC}/host`
const NAMED = `${UNNAMED} and ${NAMED_URL}`

const ADDRESSES: [string, string[]][] = [
  ['a loopback address', ['127.0.0.1']],
  ['a private address', ['192.168.1.1']],
  ['a public and a private address', ['93.184.216.35', '10.0.0.1']],
]

/** How the agent's tab gets to the name: the page on the public site, and the reply that starts the move. */
const WAYS: Record<string, { page: string; move: (w: World) => () => ModelReply }> = {
  'agent navigation': { page: '', move: (w) => () => w.open(NAMED_URL) },
  'a link click': { page: `<a href="${NAMED_URL}">Onward</a>`, move: (w) => () => call('click', { ref: w.named('Onward') }) },
  'a redirect': { page: '', move: (w) => () => w.open(`${PUBLIC}/hop`) },
  'a page script': {
    page: `<button onclick="location.href = '${NAMED_URL}'">Onward</button>`,
    move: (w) => () => call('click', { ref: w.named('Onward') }),
  },
}

async function moving(t: TestContext, way: string, addresses: string[], task: string) {
  const w = await pageWorld(t, { names: { 'inward.test': addresses } })
  if (!w) return null
  w.fixtures.routes['/host'] = WAYS[way].page
  w.fixtures.routes['/hop'] = (res: ServerResponse) => { res.writeHead(302, { Location: NAMED_URL }).end() }
  const { id, run } = await w.firstStop([w.open(`${PUBLIC}/host`), WAYS[way].move(w)], task)
  await sleep(500)
  return { w, id, run }
}

const moved = (w: World) => w.fixtures.hit('/moved').length

for (const way of Object.keys(WAYS)) {
  for (const [what, addresses] of ADDRESSES) {
    test(`CU-C-022.5 ${way} to a name resolving to ${what} asks before anything is requested`, async (t) => {
      const got = await moving(t, way, addresses, UNNAMED)
      if (!got) return
      const { w, id, run } = got
      assert.equal(moved(w), 0, `requested with no approval; state=${run.state}`)
      assert.equal(run.state, 'waiting_approval')
      assert.deepEqual(run.pending?.risks, ['local-address'])
      await w.answerAll(id, 'allow')
      await waitFor(() => moved(w) === 1, 'the allowed move', 5_000)
    })
  }

  test(`CU-C-022.5 ${way} to a resolving name the task names does not ask`, async (t) => {
    const got = await moving(t, way, ['192.168.1.1'], NAMED)
    if (!got) return
    assert.equal(got.run.state, 'finished', JSON.stringify(got.run.pending))
    assert.equal(moved(got.w), 1)
  })
}

test('CU-C-022.5 Deny of a move to a resolving name requests nothing', async (t) => {
  const got = await moving(t, 'agent navigation', ['192.168.1.1'], UNNAMED)
  if (!got) return
  assert.equal(got.run.state, 'waiting_approval')
  await got.w.answerAll(got.id, 'deny')
  await sleep(500)
  assert.equal(moved(got.w), 0)
})

test('CU-C-022.5 a name that only resolves to public addresses does not ask', async (t) => {
  const got = await moving(t, 'agent navigation', ['93.184.216.35'], UNNAMED)
  if (!got) return
  assert.equal(got.run.state, 'finished', JSON.stringify(got.run.pending))
  assert.equal(moved(got.w), 1)
})

// ── A name that changes its answer ─────────────────────────────────────────────────────────────────────────────

/** TEST-NET-1: an address of no host, public as far as any rule here can tell. */
const NO_HOST = '192.0.2.1'

/** The daemon's own Computer, its browser going through its own proxy, with names answering as `answers` says. */
async function daemonWorld(t: TestContext, answers: (nth: number) => string[]) {
  if (process.platform !== 'win32') return void t.skip('the windows-node target runs on Windows')
  const { createBrowserLocator } = await loadComputer('browser-locator')
  const { createDaemonComputer } = await loadComputer('setup')
  const installed: InstalledBrowser[] = await createBrowserLocator().installed()
  if (installed.length === 0) return void t.skip('no supported browser is installed')
  const fixtures = await serveFixtures({})
  if (!fixtures) return void t.skip('port 6997 is taken by something this test does not own')
  const h = await createHarness()
  let asked = 0
  const computer = createDaemonComputer(h.deps, () => 6997, {
    model: h.model,
    locator: { installed: () => installed },
    resolver: async () => answers(++asked),
    ownAddresses: () => ({ appPort: 6996, enginePorts: [], publishedHosts: [], machineNames: [] }),
  })
  computer.attach(fixtures.server)
  Object.assign(h.deps, { computer: computer.service })
  t.after(async () => {
    await computer.shutdown()
    killBrowsers(h.dataDir)
    await fixtures.close()
  })
  return { h, fixtures, asked: () => asked }
}

test('characterisation: CU-C-022.7 through the daemon\'s proxy a named local address loads', async (t) => {
  const w = await daemonWorld(t, () => ['127.0.0.1'])
  if (!w) return
  const url = 'http://rebind.test:6997/moved'
  w.h.model.script = [call('open_url', { url }), finish()]
  await w.h.state(await w.h.start(`Open ${url}`), 'finished')
  assert.equal(w.fixtures.hit('/moved').length, 1)
})

for (const [what, answers] of [
  ['public first and local afterwards', (nth: number) => [nth === 1 ? NO_HOST : '127.0.0.1']],
  ['public and local in turn', (nth: number) => [nth % 2 === 1 ? NO_HOST : '127.0.0.1']],
] as const) {
  test(`CU-C-022.7 a move to a name answering ${what} does not reach the local address unasked`, async (t) => {
    const w = await daemonWorld(t, answers)
    if (!w) return
    w.h.model.script = [call('open_url', { url: 'http://rebind.test:6997/moved' }), finish()]
    const id = await w.h.start('Read the news')
    await waitFor(() => w.asked() > 0, 'the name to be looked up', 10_000)
    // Long enough for a connection to this machine to have been made and answered.
    await sleep(3_000)
    assert.deepEqual(w.fixtures.hit('/moved'), [])
    assert.equal((await w.h.run(id)).pending, null)
    await w.h.stop(id)
  })
}
