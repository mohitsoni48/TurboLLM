// Checks that need a real daemon on port 6996. They run only in a window the owner opens by stopping their own
// daemon and setting TURBOLLM_COMPUTER_WINDOW=1. Windows, installed Chrome or Edge, fixtures on 6997. Run this file
// alone. The daemon's data folder is a temp one.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import diagnostics from 'node:diagnostics_channel'
import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { BootOptions } from '../boot'
import { bootTestDaemon } from '../test-support/test-daemon'
import { hideDaemonBrowserWindows, windowArgs } from '../test-support/tests/browser-windows'
import {
  browserProcesses, FIXTURE, killBrowsers, mainProcess, serveFixtures, waitFor,
} from '../test-support/tests/computer-browsers'
import {
  call, click, type ComputerPorts, finish, type ModelInput, type Scripted, ScriptedModel,
} from '../test-support/tests/computer-fakes'
import { tmpDir } from '../test-support/tmp'

hideDaemonBrowserWindows()

const CHILD = 'TURBOLLM_COMPUTER_CHILD'
const closed = process.env.TURBOLLM_COMPUTER_WINDOW !== '1' || process.platform !== 'win32'
const shut = closed
  ? 'needs a daemon on 6996: on Windows, stop yours and set TURBOLLM_COMPUTER_WINDOW=1 to open the window'
  : false
// The child of a forced-kill test loads this file to serve, not to test again.
const skip = process.env[CHILD] ? 'the daemon side of a forced-kill test' : shut

async function assert6996Free(): Promise<void> {
  const probe = createServer().listen(6996)
  const failed = await Promise.race([once(probe, 'listening').then(() => null), once(probe, 'error').then(([e]) => e)])
  assert.equal(failed, null, 'port 6996 is in use: stop your TurboLLM daemon before opening this window')
  await new Promise((resolve) => probe.close(resolve))
}

/** A real daemon on 6996 with Computer on, a scripted model, and one run started. */
async function daemon(ports: Partial<ComputerPorts>, task: string) {
  await assert6996Free()
  const d = await bootTestDaemon(
    (c) => { Object.assign(c.daemon.experimental, { computer: true }) },
    { listenPort: 6996, computer: ports } as Partial<BootOptions>,
  )
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${d.origin}/api/v1/computer${path}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    })
    return res.json() as Promise<any>
  }
  const { id } = await api('POST', '/runs', { task })
  assert.ok(id, 'the run did not start')
  const ended = async () => {
    for (let tries = 0; tries < 300; tries++) {
      const run = await api('GET', `/runs/${id}`)
      if (run.state !== 'running') return run
      await sleep(100)
    }
    throw new Error('the run did not end')
  }
  return { d, ended }
}

/** Every request any server in this process received, with the status it was answered with. */
function recordRequests() {
  const all: { url: string; response: ServerResponse }[] = []
  const onRequest = (message: unknown) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse }
    all.push({ url: request.url ?? '', response })
  }
  diagnostics.subscribe('http.server.request.start', onRequest)
  return { all, stop: () => diagnostics.unsubscribe('http.server.request.start', onRequest) }
}

/** Every way a page asks for an address without the user doing anything. */
const probing = (targets: string[]) => `for (const url of ${JSON.stringify(targets)}) {
    fetch(url, { mode: 'no-cors' }).catch(() => {})
    new Image().src = url + '-image'
    const frame = document.createElement('iframe'); frame.src = url + '-frame'; document.body.append(frame)
    try { new WebSocket(url.replace('http', 'ws') + '-socket') } catch {}
  }`

/** Probes as it loads, and says on its own address when it has. */
const probesOnLoad = (targets: string[]) => `<p>probe</p><script>
  ${probing(targets)}
  setTimeout(() => fetch('/probed'), 1500)
</script>`

/** Probes only when the agent clicks, so a test can change what is TurboLLM's after the page has loaded. */
const probesOnClick = (targets: string[]) => `<button onclick="probe()">Probe</button><script>
  function probe() { ${probing(targets)} }
</script>`

type Fixtures = NonNullable<Awaited<ReturnType<typeof serveFixtures>>>
type Requests = ReturnType<typeof recordRequests>['all']

interface Visit {
  page: string
  publishedHosts?: string[]
  /** What the model does once the page is open. */
  afterOpen: (own: { enginePorts: number[] }) => Scripted[]
  probed: (fixtures: Fixtures, requests: Requests) => boolean
}

async function visit({ page, publishedHosts = [], afterOpen, probed }: Visit) {
  const fixtures = await serveFixtures({ '/probe': page, '/redirect': '' })
  assert.ok(fixtures, 'port 6997 is taken by something this test does not own')
  const model = new ScriptedModel()
  const own = { appPort: 6996, enginePorts: [] as number[], publishedHosts, machineNames: [] }
  model.script = [call('open_url', { url: `${FIXTURE}/probe` }), ...afterOpen(own), call('wait'), finish()]
  const requests = recordRequests()
  const resolver = async () => ['127.0.0.1']
  const { d, ended } = await daemon({ model, ownAddresses: () => own, resolver }, 'Test localhost:6997')
  try {
    const run = await ended()
    assert.equal(run.state, 'finished')
    await waitFor(() => probed(fixtures, requests.all), 'the page to finish probing')
    return { requests: requests.all, fixtures, steps: run.steps as { result: string }[] }
  } finally {
    requests.stop()
    await d.stop()
    killBrowsers(d.dataDir)
    await fixtures.close()
  }
}

const visitProbes = (targets: string[], publishedHosts?: string[]) => visit({
  page: probesOnLoad(targets),
  publishedHosts,
  afterOpen: () => [call('wait')],
  probed: (fixtures) => fixtures.hit('/probed').length === 1,
})

/** The ref the model was given for the button of this name. */
function buttonRef(input: ModelInput, name: string): string {
  const shown = (input.messages as { content: unknown }[]).map((m) => String(m.content)).join('\n')
  const found = new RegExp(`\\[([^\\]]+)\\] button "${name}"`).exec(shown)
  assert.ok(found, `the model was shown no ${name} button`)
  return found[1]
}

test('CU-C-021.2 a request from a page in the controlled browser to the app\'s address is blocked', { skip }, async () => {
  const names = ['localhost', '127.0.0.1', '[::1]', '127.0.0.2']
  const { requests } = await visitProbes(names.map((name) => `http://${name}:6996/marker`))
  for (const { url, response } of requests.filter((r) => r.url.includes('/marker'))) {
    assert.ok(url.startsWith('http://') || url.startsWith('ws://'), `the app itself received ${url}`)
    assert.ok(response.statusCode >= 400, `${url} was answered ${response.statusCode}`)
  }
})

test('CU-C-021.3 page requests to an engine port TurboLLM started later are blocked', { skip }, async () => {
  const probes = (requests: Requests) => requests.filter((r) => r.url.includes('/engine'))
  const { requests, fixtures, steps } = await visit({
    page: probesOnClick(['http://127.0.0.1:6997/engine']),
    // Listed only after the page has loaded, as an engine started after the browser is, and before the page probes.
    afterOpen: (own) => [(input) => {
      own.enginePorts = [6997]
      return click(buttonRef(input, 'Probe'))
    }],
    // The fetch and the image: the browser refuses the frame before sending it, and a WebSocket's CONNECT is not a
    // request here. Port 6997 is closed to the page now, so it cannot say that it is done.
    probed: (_, all) => probes(all).length >= 2 && probes(all).every((r) => r.response.writableEnded),
  })
  // The click, whose only page load is the frame's.
  assert.equal(steps[1].result, 'blocked', JSON.stringify(steps))
  assert.deepEqual(fixtures.hit('/engine').map((s) => s.path), [])
  for (const { url, response } of probes(requests)) {
    assert.ok(response.statusCode >= 400, `${url} was answered ${response.statusCode}`)
  }
})

test('CU-C-021.4 page requests to a published TurboLLM address are blocked', { skip }, async () => {
  const run = await visitProbes(['http://box.example-tunnel.net:6997/published'], ['box.example-tunnel.net'])
  assert.deepEqual(run.fixtures.hit('/published').map((s) => s.path), [])
})

// ── Forced kill ────────────────────────────────────────────────────────────────────────────────────────────────

/** The child side: a daemon with a run waiting and its browser open, until it is killed. */
async function serveUntilKilled(): Promise<void> {
  const model = new ScriptedModel()
  model.script = [call('ask_user', { question: 'Wait here.', needs: 'window' })]
  const { d, ended } = await daemon({ model }, 'Wait')
  assert.equal((await ended()).state, 'waiting_user')
  process.stdout.write(`READY ${d.dataDir}\n`)
}

/** Under the 60 s a test may take, so that a child that never gets ready is ended here and does not keep 6996. */
const READY_MS = 45_000

/** `turbollm` as Task Manager sees it, ended with End task: that process alone, no tree. */
async function killedDaemon() {
  await assert6996Free()
  // With the test runner's NODE_TEST_CONTEXT the child reports its tests on stdout in binary, ahead of READY on the
  // same line.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env
  const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url)], {
    env: { ...env, [CHILD]: '1' }, stdio: ['ignore', 'pipe', 'inherit'],
  })
  const tooLate = setTimeout(() => child.kill(), READY_MS)
  let dataDir = ''
  for await (const line of createInterface({ input: child.stdout! })) {
    if (line.startsWith('READY ')) { dataDir = line.slice(6); break }
  }
  clearTimeout(tooLate)
  assert.ok(dataDir, 'the daemon did not get ready')
  return { child, dataDir }
}

async function killAndWait(run: Awaited<ReturnType<typeof killedDaemon>>): Promise<void> {
  assert.ok(browserProcesses(run.dataDir).length > 0, 'no controlled browser to begin with')
  execFileSync('taskkill', ['/F', '/PID', String(run.child.pid)])
  await waitFor(() => browserProcesses(run.dataDir).length === 0, 'every controlled browser process to end')
}

test('CU-C-025.1 when TurboLLM is killed the controlled browser closes', { skip }, async () => {
  const run = await killedDaemon()
  try {
    await killAndWait(run)
  } finally {
    run.child.kill()
    killBrowsers(run.dataDir)
  }
})

test('CU-W-002.1 ending TurboLLM forcibly leaves the user\'s own browser running', { skip }, async () => {
  const run = await killedDaemon()
  const userProfile = tmpDir('tllm-user-browser-')
  const main = mainProcess(browserProcesses(run.dataDir))!
  const exe = /^"?([^"]+?\.exe)/i.exec(main.commandLine)![1]
  const user = execFile(exe, [`--user-data-dir=${userProfile}`, '--no-first-run', ...windowArgs(), 'about:blank'])
  try {
    await waitFor(() => browserProcesses(userProfile).length > 0, 'the user\'s browser')
    await killAndWait(run)
    assert.ok(mainProcess(browserProcesses(userProfile)), 'the user\'s browser was ended too')
  } finally {
    run.child.kill()
    user.kill()
    killBrowsers(userProfile)
    killBrowsers(run.dataDir)
  }
})

if (process.env[CHILD]) await serveUntilKilled()
