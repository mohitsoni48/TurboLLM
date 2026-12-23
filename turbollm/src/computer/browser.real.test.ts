// The real browser adapter in the installed Chrome or Edge, with fixture pages on port 6997 and a scripted model.
// Windows only. Each test starts its own data folder and ends only the processes that folder names.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { needsWindow, windowArgs } from '../test-support/tests/browser-windows'
import {
  browserProcesses, casePage, FIXTURE, killBrowsers, mainProcess, serveFixtures, takeFixtureTurn, waitFor,
} from '../test-support/tests/computer-browsers'
import {
  type BrowserId, type BrowserLauncher, call, type ControlledBrowser, deferred, finish, type InstalledBrowser,
  type ModelReply, type PageElement, type PageObservation,
} from '../test-support/tests/computer-fakes'
import { createHarness } from '../test-support/tests/computer-harness'
import { loadComputer, vectors, vectorsMissing } from '../test-support/tests/computer-load'
import { tmpDir } from '../test-support/tmp'

await takeFixtureTurn()

const TASK = 'Test the pages on localhost:6997'

interface WorldOptions {
  dataDir?: string
  only?: BrowserId
  extraArgs?: string[]
}

/** A harness on the real locator and launcher, the fixture server, and what the browser last showed the agent. */
async function world(t: TestContext, options: WorldOptions = {}) {
  if (process.platform !== 'win32') return void t.skip('the windows-node target runs on Windows')
  const { createBrowserLocator } = await loadComputer('browser-locator')
  const { createBrowserLauncher } = await loadComputer('browser-launcher')
  const locator = createBrowserLocator()
  const installed: InstalledBrowser[] = await locator.installed()
  const usable = installed.filter((b) => !options.only || b.id === options.only)
  if (usable.length === 0) return void t.skip(`${options.only ?? 'no supported browser'} is not installed`)
  const fixtures = await serveFixtures({})
  if (!fixtures) return void t.skip('port 6997 is taken by something this test does not own, so it cannot serve its pages')
  const seen: PageObservation[] = []
  const real: BrowserLauncher = createBrowserLauncher({ extraArgs: [...windowArgs(), ...(options.extraArgs ?? [])] })
  const launcher: BrowserLauncher = {
    launch: async (o) => {
      const browser: ControlledBrowser = await real.launch(o)
      const observe = browser.observe.bind(browser)
      browser.observe = async () => {
        const observation = await observe()
        seen.push(observation)
        return observation
      }
      return browser
    },
  }
  const h = await createHarness({
    dataDir: options.dataDir,
    ports: () => ({
      locator: { installed: () => usable },
      launcher,
      ownAddresses: () => ({ appPort: 6996, enginePorts: [], publishedHosts: [], machineNames: [] }),
    }),
  })
  t.after(async () => {
    await h.service.shutdown()
    killBrowsers(h.dataDir)
    await fixtures.close()
  })

  const latest = () => seen.at(-1)!
  const element = (match: (e: PageElement) => boolean): string => {
    const found = latest().elements.find(match)
    assert.ok(found, `no such element on ${latest().url}: ${JSON.stringify(latest().elements)}`)
    return found.ref
  }
  const named = (name: string) => element((e) => (e.accessibleName || e.name).trim() === name)
  const clickOn = (name: string) => () => call('click', { ref: named(name) })
  const openPage = (path: string) => call('open_url', { url: `${FIXTURE}${path}` })

  /** Runs the replies and a finish, allowing every request, to the end. */
  async function play(script: (ModelReply | (() => ModelReply))[]) {
    h.model.script = [...script, finish()]
    const id = await h.start(TASK)
    for (;;) {
      const run = await h.until(id, (r) => r.pending !== null || r.state !== 'running', 'a request or the end')
      if (!run.pending) return run
      await h.answer(id, run.pending.id, 'allow')
    }
  }

  return { h, fixtures, seen, latest, element, named, clickOn, openPage, play, installed }
}

type World = NonNullable<Awaited<ReturnType<typeof world>>>

async function visit(w: World, path = '/start') {
  const run = await w.play([w.openPage(path)])
  assert.equal(run.state, 'finished', JSON.stringify(run))
  return w.fixtures.hit(path).at(-1)!
}

// ── The window and the profile ─────────────────────────────────────────────────────────────────────────────────

test('CU-C-006.2 starting a run opens a visible browser window', { skip: needsWindow('it asserts the window is visible') }, async (t) => {
  const w = await world(t)
  if (!w) return
  const request = await visit(w)
  assert.ok(!request.userAgent.includes('Headless'), request.userAgent)
  const main = mainProcess(browserProcesses(w.h.dataDir))
  assert.ok(main && !main.commandLine.includes('--headless'), main?.commandLine)
})

test('CU-C-006.4 after a run the window stays open and the next run uses it', async (t) => {
  const w = await world(t)
  if (!w) return
  await visit(w)
  const first = mainProcess(browserProcesses(w.h.dataDir))?.pid
  await visit(w, '/again')
  assert.ok(first)
  assert.equal(mainProcess(browserProcesses(w.h.dataDir))?.pid, first)
})

test('CU-C-025.5 the controlled browser is started with its own protections on and no debugging port', async (t) => {
  const w = await world(t)
  if (!w) return
  await visit(w)
  for (const p of browserProcesses(w.h.dataDir).filter((p) => !p.commandLine.includes('--type='))) {
    assert.doesNotMatch(p.commandLine, /--no-sandbox|--disable-setuid-sandbox|--disable-web-security|--remote-debugging-port|--ignore-certificate-errors/)
  }
})

test('CU-C-007.1 the controlled browser has none of the everyday browser\'s sign-ins, history or extensions', async (t) => {
  const w = await world(t)
  if (!w) return
  const request = await visit(w)
  assert.equal(request.cookie, '')
  const main = mainProcess(browserProcesses(w.h.dataDir))!
  const profile = /--user-data-dir=("[^"]+"|[^"]\S*)/.exec(main.commandLine)?.[1].replaceAll('"', '')
  assert.ok(profile?.toLowerCase().startsWith(w.h.dataDir.toLowerCase()), main.commandLine)
  assert.doesNotMatch(main.commandLine, /--load-extension|--profile-directory/)
})

const signIn = (w: World) => {
  w.fixtures.routes['/signin'] = (res) => res.writeHead(200, { 'Set-Cookie': 'session=alice; Max-Age=86400', 'Content-Type': 'text/html' }).end('<p>signed in</p>')
}

test('CU-C-007.2 a sign-in made in the controlled browser is there in a later run after a restart', async (t) => {
  const before = await world(t)
  if (!before) return
  signIn(before)
  await visit(before, '/signin')
  await before.h.service.shutdown()
  await before.fixtures.close()
  const after = await world(t, { dataDir: before.h.dataDir })
  if (!after) return
  assert.equal((await visit(after, '/account')).cookie, 'session=alice')
})

test('CU-C-007.3 after Clear browser data the sign-in is gone', async (t) => {
  const w = await world(t)
  if (!w) return
  signIn(w)
  await visit(w, '/signin')
  assert.ok((await w.h.api('DELETE', '/browser-data')).status < 300)
  assert.equal((await visit(w, '/account')).cookie, '')
})

test('CU-W-001.1 with Chrome and Edge installed a new profile uses Chrome', async (t) => {
  const w = await world(t)
  if (!w) return
  const ids = w.installed.map((b) => b.id)
  if (!ids.includes('chrome') || !ids.includes('edge')) return t.skip('needs both Chrome and Edge')
  const { userAgent } = await visit(w)
  assert.ok(userAgent.includes('Chrome/') && !userAgent.includes('Edg/'), userAgent)
})

test('CU-W-001.2 with only Edge installed the run uses Edge with the Computer profile', async (t) => {
  const w = await world(t, { only: 'edge' })
  if (!w) return
  assert.match((await visit(w)).userAgent, /Edg\//)
  assert.match(mainProcess(browserProcesses(w.h.dataDir))!.commandLine, /msedge/i)
})

// ── Tabs ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('CU-C-009.4 a tab the agent\'s action opens becomes the agent\'s tab', async (t) => {
  const w = await world(t)
  if (!w) return
  w.fixtures.routes['/opener'] = '<a href="/child" target="_blank">Child</a>'
  await w.play([w.openPage('/opener'), w.clickOn('Child'), call('wait')])
  assert.equal(w.latest().url, `${FIXTURE}/child`)
})

test('CU-C-009.5 a tab the user opens does not change which tab the agent observes and acts on', { skip: needsWindow('a second start of the browser adds a tab only to a window') }, async (t) => {
  const w = await world(t)
  if (!w) return
  w.fixtures.routes['/agent'] = `<button onclick="fetch('/hit-agent')">Next</button>`
  w.fixtures.routes['/user-tab'] = `<button onclick="fetch('/hit-user')">Next</button>`
  const held = deferred<ModelReply>()
  w.h.model.script = [w.openPage('/agent'), held, finish()]
  const id = await w.h.start(TASK)
  await w.h.until(id, () => w.h.model.inputs.length === 2, 'the agent page')
  // What a user does: the same browser, asked to open an address, adds a tab to the window it already has.
  const main = mainProcess(browserProcesses(w.h.dataDir))!
  const exe = w.installed[0].executable
  const profile = /--user-data-dir=("[^"]+"|[^"]\S*)/.exec(main.commandLine)![1].replaceAll('"', '')
  execFile(exe, [`--user-data-dir=${profile}`, `${FIXTURE}/user-tab`])
  await waitFor(() => w.fixtures.hit('/user-tab').length === 1, 'the user\'s tab')
  held.resolve(w.clickOn('Next')())
  await w.h.state(id, 'finished')
  await waitFor(() => w.fixtures.hit('/hit-agent').length === 1, 'the click on the agent\'s tab')
  assert.equal(w.fixtures.hit('/hit-user').length, 0)
  assert.equal(w.latest().url, `${FIXTURE}/agent`)
})

test('CU-C-009.6 if the agent\'s tab closes the run continues on its opener, or else the newest remaining tab', async (t) => {
  const w = await world(t)
  if (!w) return
  w.fixtures.routes['/first'] = '<a href="/second" target="_blank" rel="opener">Second</a>'
  w.fixtures.routes['/second'] = '<a href="/third" target="_blank" rel="opener">Third</a><button onclick="window.close()">Close this tab</button>'
  w.fixtures.routes['/third'] = '<button onclick="window.opener.close()">Close opener</button><button onclick="window.close()">Close this tab</button>'
  await w.play([w.openPage('/first'), w.clickOn('Second'), w.clickOn('Close this tab'), call('wait')])
  assert.equal(w.latest().url, `${FIXTURE}/first`)
  await w.play([w.openPage('/first'), w.clickOn('Second'), w.clickOn('Third'), w.clickOn('Close opener'), w.clickOn('Close this tab'), call('wait')])
  assert.equal(w.latest().url, `${FIXTURE}/first`)
})

// ── Risk signals on real pages ─────────────────────────────────────────────────────────────────────────────────

/** The action of a risk vector, on the element the page it describes holds. */
function riskReply(w: World, input: any): () => ModelReply {
  const marks = input.model_marks ? { risky: input.model_marks === 'risky' } : {}
  const extra = { ...marks, ...(input.auto_allow ? { autoAllow: true } : {}) }
  return () => {
    if (input.dialog) return call('answer_dialog', { accept: input.dialog.accept })
    const control = input.control
    const ref = control
      ? w.element((e) => e.name.trim() === control.name.trim() && (control.accessible_name === undefined || (e.accessibleName ?? '') === control.accessible_name))
      : w.element((e) => e.kind === 'field')
    if (input.action === 'key') return call('press_key', { key: 'Enter', ref, ...extra })
    if (input.action === 'type') return call('type', { ref, text: 'x', ...extra })
    return call('click', { ref, ...extra })
  }
}

async function assertRiskCase(w: World, id: string, input: any, asks: boolean): Promise<void> {
  w.fixtures.routes[`/case/${id}`] = casePage(input)
  const changes = () => w.fixtures.hit('/changed').length + w.fixtures.hit('/submitted').length
  const before = changes()
  const open = input.dialog ? [w.openPage(`/case/${id}`), w.clickOn('Open dialog')] : [w.openPage(`/case/${id}`)]
  w.h.model.script = [...open, riskReply(w, input), finish()]
  const run = await w.h.start(TASK)
  const got = await w.h.until(run, (r) => r.pending !== null || r.state !== 'running', `${id}: a request or the end`)
  assert.equal(got.pending !== null, asks, `${id}: ${JSON.stringify(got)}`)
  if (!asks) return assert.equal(got.state, 'finished', id)
  await sleep(300)
  assert.equal(changes(), before, `${id} changed the page before an answer`)
  await w.h.stop(run)
  await w.h.state(run, 'stopped')
}

for (const criterion of ['CU-C-016.1', 'CU-C-016.2', 'CU-C-016.3', 'CU-C-016.4', 'CU-C-016.5', 'CU-C-016.6', 'CU-C-016.7', 'CU-C-016.8', 'CU-C-020.2']) {
  test(`${criterion} each of its risk cases asks, or not, on a real page`, { skip: vectorsMissing }, async (t) => {
    const w = await world(t)
    if (!w) return
    // A whole criterion ID: CU-C-016.1 is not CU-C-016.10.
    const named = new RegExp(`${criterion.replaceAll('.', '\\.')}(?!\\d)`)
    const cases = vectors('risk').filter((c) => named.test(c.note))
    assert.ok(cases.length > 0)
    for (const c of cases) await assertRiskCase(w, c.id, c.input, c.expect.asks)
  })
}

// ── Blocked features ───────────────────────────────────────────────────────────────────────────────────────────

test('CU-C-023.1 a download saves no file and the step says it was blocked', async (t) => {
  const w = await world(t)
  if (!w) return
  const name = `tllm-fixture-download-${Date.now()}.bin`
  w.fixtures.routes['/downloads'] = '<a href="/file">Get the file</a>'
  w.fixtures.routes['/file'] = (res) => res.writeHead(200, { 'Content-Disposition': `attachment; filename="${name}"` }).end('payload')
  const run = await w.play([w.openPage('/downloads'), w.clickOn('Get the file'), call('wait')])
  assert.equal(run.steps[1].result, 'blocked', JSON.stringify(run.steps))
  assert.ok(!existsSync(join(homedir(), 'Downloads', name)))
  assert.ok(!readdirSync(w.h.dataDir, { recursive: true }).some((f) => String(f).includes(name)))
})

test('CU-C-023.2 no local file can be chosen for upload by the agent', async (t) => {
  const w = await world(t)
  if (!w) return
  w.fixtures.routes['/upload'] = `<input type="file" aria-label="Attach" onchange="fetch('/chosen')">`
  const run = await w.play([w.openPage('/upload'), w.clickOn('Attach'), call('wait')])
  assert.equal(run.state, 'finished')
  assert.equal(run.steps[1].result, 'blocked', JSON.stringify(run.steps))
  assert.equal(w.fixtures.hit('/chosen').length, 0)
})

test('CU-C-023.3 camera, microphone, location and notification requests are refused', async (t) => {
  const w = await world(t)
  if (!w) return
  w.fixtures.routes['/permissions'] = `<button onclick="ask()">Ask</button><script>
    async function ask() {
      navigator.geolocation.getCurrentPosition(() => fetch('/granted'), () => {})
      navigator.mediaDevices.getUserMedia({ video: true, audio: true }).then(() => fetch('/granted'), () => {})
      await Notification.requestPermission()
      for (const name of ['camera', 'microphone', 'geolocation', 'notifications']) {
        fetch('/permission?' + name + '=' + (await navigator.permissions.query({ name })).state)
      }
    }</script>`
  await w.play([w.openPage('/permissions'), w.clickOn('Ask'), call('wait')])
  await waitFor(() => w.fixtures.hit('/permission?').length === 4, 'the four permission states')
  assert.deepEqual(w.fixtures.hit('/permission?').map((s) => s.path.split('=')[1]), ['denied', 'denied', 'denied', 'denied'])
  assert.equal(w.fixtures.hit('/granted').length, 0)
})

// ── Ending ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('CU-C-024.4 closing the controlled window ends the run as stopped', { skip: needsWindow('it closes the window as its close button does') }, async (t) => {
  const w = await world(t)
  if (!w) return
  w.h.model.script = [w.openPage('/open'), call('ask_user', { question: 'Close the window.', needs: 'window' })]
  const id = await w.h.start(TASK)
  await w.h.state(id, 'waiting_user')
  // Without /F the window is asked to close, as its close button does.
  execFile('taskkill', ['/PID', String(mainProcess(browserProcesses(w.h.dataDir))!.pid)])
  await waitFor(() => browserProcesses(w.h.dataDir).length === 0, 'the window to close')
  await w.h.state(id, 'stopped')
})

test('CU-C-025.1 when TurboLLM exits the controlled browser closes', async (t) => {
  const w = await world(t)
  if (!w) return
  await visit(w)
  assert.ok(browserProcesses(w.h.dataDir).length > 0)
  await w.h.service.shutdown()
  await waitFor(() => browserProcesses(w.h.dataDir).length === 0, 'every browser process to end')
})

// ── Pictures ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The picture of a form after `value` was typed into its one field. */
async function pictureAfterTyping(w: World, field: string, value: string): Promise<string> {
  w.fixtures.routes['/form'] = `${field}<button>Next</button>`
  const run = await w.play([
    w.openPage('/form'),
    () => call('type', { ref: w.element((e) => e.kind === 'field'), text: value }),
    w.clickOn('Next'),
    call('wait'),
  ])
  const picture = await w.h.send('GET', `/api/v1/computer/runs/${run.id}/pictures/${run.steps.at(-1)!.picture}`)
  assert.equal(picture.status, 200)
  return picture.text
}

test('CU-C-028.3 sensitive fields are obscured in saved page pictures', async (t) => {
  const w = await world(t, { dataDir: tmpDir('tllm-pictures-') })
  if (!w) return
  const plain = '<label>Promo code <input></label>'
  assert.notEqual(await pictureAfterTyping(w, plain, '11111111'), await pictureAfterTyping(w, plain, '99999999'), 'pictures show typed text')
  const card = '<label>Card number <input autocomplete="cc-number"></label>'
  assert.equal(await pictureAfterTyping(w, card, '11111111'), await pictureAfterTyping(w, card, '99999999'))
})

// ── Keys spelled as characters ─────────────────────────────────────────────────────────────────────────────────

/** The run after `script`: stopped at its first request, or ended without one. */
async function firstStop(w: World, script: (ModelReply | (() => ModelReply))[], task = TASK) {
  w.h.model.script = [...script, finish()]
  const id = await w.h.start(task)
  return w.h.until(id, (r) => r.pending !== null || r.state !== 'running', 'a request or the end')
}

for (const [spelling, key] of [['carriage return', '\r'], ['line feed', '\n']] as const) {
  test(`CU-C-015.1 CU-C-016.1 a ${spelling} on a button named Delete account changes nothing before Allow`, async (t) => {
    const w = await world(t)
    if (!w) return
    w.fixtures.routes['/danger'] = `<button onclick="fetch('/deleted')">Delete account</button>`
    const run = await firstStop(w, [w.openPage('/danger'), () => call('press_key', { key, ref: w.named('Delete account') })])
    await sleep(500)
    assert.equal(w.fixtures.hit('/deleted').length, 0, 'the button fired with no approval')
    assert.equal(run.state, 'waiting_approval')
  })
}

// ── Embedded frames and subresources ───────────────────────────────────────────────────────────────────────────

/** public.test stands for a site on the internet; the browser finds it on this machine, where the fixtures are. */
const PUBLIC = 'http://public.test:6997'
const asPublic = { extraArgs: ['--host-resolver-rules=MAP public.test 127.0.0.1'] }

/** A page that frames `/inner` at another address, and what the run did about it. */
async function framing(w: World, host: string, task: string) {
  w.fixtures.routes['/host'] = '<iframe src="http://127.0.0.1:6997/inner"></iframe>'
  const run = await firstStop(w, [call('open_url', { url: `${host}/host` }), call('wait')], task)
  await sleep(1000)
  return run
}

async function assertAsksBeforeTheFrameLoads(w: World, host: string, task: string) {
  const run = await framing(w, host, task)
  assert.equal(w.fixtures.hit('/inner').length, 0, `the frame was requested before any Allow; state=${run.state}`)
  assert.equal(run.state, 'waiting_approval')
  assert.deepEqual(run.pending?.risks, ['local-address'])
  await w.h.answer(run.id, run.pending!.id, 'deny')
  await w.h.state(run.id, 'finished')
  assert.equal(w.fixtures.hit('/inner').length, 0, 'the refused frame was requested')
}

test('CU-C-022.2 a public page that frames an unnamed local address asks before the request is sent', async (t) => {
  const w = await world(t, asPublic)
  if (!w) return
  await assertAsksBeforeTheFrameLoads(w, PUBLIC, `Read ${PUBLIC}/host`)
})

test('CU-C-022.4 a frame at another spelling of the named machine asks before the request is sent', async (t) => {
  const w = await world(t)
  if (!w) return
  await assertAsksBeforeTheFrameLoads(w, FIXTURE, TASK)
})

test('characterisation: CU-C-022.3 a frame at the host and port named in the task does not ask', async (t) => {
  const w = await world(t)
  if (!w) return
  const run = await framing(w, FIXTURE, `${TASK} and http://127.0.0.1:6997/`)
  assert.equal(run.state, 'finished', JSON.stringify(run.pending))
  assert.equal(w.fixtures.hit('/inner').length, 1)
})

/** Requests to a private address that say where they come from, and ones that say nothing. */
const inwardRequests = (tag: string) => `<img src="http://127.0.0.1:6997/${tag}-img">
<img referrerpolicy="no-referrer" src="http://127.0.0.1:6997/${tag}-img-noref">
<script>fetch('http://127.0.0.1:6997/${tag}-fetch-noref', { mode: 'no-cors', referrerPolicy: 'no-referrer' })</script>`

test('D5 a public page cannot reach a private address by sending no referrer', async (t) => {
  const w = await world(t, asPublic)
  if (!w) return
  w.fixtures.routes['/host'] = inwardRequests('in')
  await firstStop(w, [call('open_url', { url: `${PUBLIC}/host` }), call('wait')], `Read ${PUBLIC}/host`)
  await sleep(1000)
  assert.deepEqual(w.fixtures.hit('/in-').map((s) => s.path), [])
})

test('characterisation: D5 a local page still loads its own local requests that send no referrer', async (t) => {
  const w = await world(t)
  if (!w) return
  w.fixtures.routes['/host'] = inwardRequests('own')
  await firstStop(w, [w.openPage('/host'), call('wait')])
  await waitFor(() => w.fixtures.hit('/own-').length === 3, 'the three requests')
})

// ── Pictures of fields named without a label element ───────────────────────────────────────────────────────────

for (const [naming, markup] of [
  ['aria-labelledby', '<span id="l">Card number</span> <input aria-labelledby="l">'],
  ['title', '<input title="Card number">'],
] as const) {
  test(`CU-C-028.3 a sensitive field named by ${naming} is obscured in saved page pictures`, async (t) => {
    const w = await world(t, { dataDir: tmpDir('tllm-pictures-') })
    if (!w) return
    const first = await pictureAfterTyping(w, markup, '11111111')
    const second = await pictureAfterTyping(w, markup, '99999999')
    assert.ok(first === second, 'the two pictures differ, so the typed value shows in them')
  })
}
