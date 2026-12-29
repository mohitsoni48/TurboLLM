// A run in the installed Chrome or Edge against fixture pages on port 6997, with a scripted model, for tests that ask
// what a hostile or awkward page can get past. Windows only. It ends only the processes its data folder names.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type { TestContext } from 'node:test'
import { BrowserGateway } from '../../computer/browser-gateway'
import { windowArgs } from './browser-windows'
import { killBrowsers, serveFixtures, waitFor } from './computer-browsers'
import {
  type BrowserLauncher, call, type ControlledBrowser, deferred, finish, type InstalledBrowser, type ModelReply,
  type PageElement, type PageObservation, type Run,
} from './computer-fakes'
import { createHarness } from './computer-harness'
import { loadComputer } from './computer-load'

export const TASK = 'Use http://localhost:6997/'
/** A second spelling of the fixture machine, which a task has to name too. */
export const BOTH_SPELLINGS = 'Use http://localhost:6997/ and http://127.0.0.1:6997/'
/** A site on the internet, as far as TurboLLM can tell; the browser finds it on this machine, where the fixtures are. */
export const PUBLIC = 'http://public.test:6997'
export const PUBLIC_ADDRESS = '93.184.216.34'

/** Names that stand for other machines, with what TurboLLM's resolver answers for each. The browser itself is sent to
 *  the fixtures for all of them. `public.test` is always one. */
export function machinesNamed(others: Record<string, string[]>) {
  const names: Record<string, string[]> = { 'public.test': [PUBLIC_ADDRESS], ...others }
  return {
    hostRules: Object.keys(names).map((name) => `MAP ${name} 127.0.0.1`).join(', '),
    resolver: async (host: string): Promise<string[]> => names[host] ?? [PUBLIC_ADDRESS],
  }
}

export interface PageWorldOptions {
  names?: Record<string, string[]>
  /** Added to the browser's arguments. */
  args?: string[]
}

export async function pageWorld(t: TestContext, options: PageWorldOptions = {}) {
  if (process.platform !== 'win32') return void t.skip('the windows-node target runs on Windows')
  const { createBrowserLocator } = await loadComputer('browser-locator')
  const { createBrowserLauncher } = await loadComputer('browser-launcher')
  const installed: InstalledBrowser[] = await createBrowserLocator().installed()
  if (installed.length === 0) return void t.skip('no supported browser is installed')
  const served = await serveFixtures({})
  if (!served) return void t.skip('port 6997 is taken by something this test does not own, so it cannot serve its pages')
  const fixtures = served

  const { hostRules, resolver } = machinesNamed(options.names ?? {})
  // The one resolver goes to both places a rule about names can live: the service's port and the launcher.
  // The browser goes through the gateway as it does under the daemon. The gateway shares the fixtures' listener on
  // 6997 and judges by the made-up addresses, but dials the fixtures.
  const gateway = new BrowserGateway(
    { ownAddresses: () => ({ appPort: 6996, enginePorts: [], publishedHosts: [], machineNames: [] }), resolver, dial: () => '127.0.0.1' },
    () => 6997,
  )
  gateway.attach(fixtures.server)
  t.after(() => gateway.close())
  const real: BrowserLauncher = createBrowserLauncher({
    extraArgs: [...windowArgs(), `--host-resolver-rules=${hostRules}`, ...(options.args ?? [])], resolver, gateway,
  })
  const seen: PageObservation[] = []
  let opened: ControlledBrowser | null = null
  const launcher: BrowserLauncher = {
    launch: async (o) => {
      const browser: ControlledBrowser = await real.launch(o)
      opened = browser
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
    ports: () => ({
      locator: { installed: () => installed },
      launcher,
      resolver,
      ownAddresses: () => ({ appPort: 6996, enginePorts: [], publishedHosts: [], machineNames: [] }),
    }),
  })
  t.after(async () => {
    await h.service.shutdown()
    killBrowsers(h.dataDir)
    await fixtures.close()
  })

  /** The element of the latest page called `name`: the innermost one, else the first element of all. */
  const named = (name: string): string => {
    const elements = seen.at(-1)!.elements
    const called = (e: PageElement) => e.name.trim() === name || (e.accessibleName ?? '').trim() === name
    const found = elements.filter(called).at(-1) ?? elements[0]
    assert.ok(found, `no elements on ${seen.at(-1)!.url}`)
    return found.ref
  }
  const field = (): string => {
    const found = seen.at(-1)!.elements.find((e) => e.kind === 'field')
    assert.ok(found, `no field: ${JSON.stringify(seen.at(-1)!.elements)}`)
    return found.ref
  }
  const open = (url: string) => call('open_url', { url })

  /** Runs the replies and a finish, to the first request or to the end. */
  async function firstStop(script: (ModelReply | (() => ModelReply))[], task = TASK) {
    h.model.script = [...script, finish()]
    const id = await h.start(task)
    const run = await h.until(id, (r) => r.pending !== null || r.state !== 'running', 'a request or the end')
    return { id, run }
  }

  /** Opens `url`, waits until the page says it has the focus where the test wants it, then presses `key` with no
   *  element named, and stops at the first request or at the end. */
  async function pressFocused(url: string, key: string, task = TASK) {
    const held = deferred<ModelReply>()
    h.model.script = [open(url), call('wait'), held, finish()]
    const id = await h.start(task)
    await h.until(id, () => h.model.inputs.length === 3, 'the page')
    await waitFor(() => fixtures.hit('/focused').length > 0, 'the focus to land', 5_000)
    held.resolve(call('press_key', { key }))
    const run = await h.until(id, (r) => r.pending !== null || r.state !== 'running', 'a request or the end')
    // A press that was not asked about has had time to do its work.
    await sleep(500)
    return { id, run }
  }

  /** Answers every request, approvals with `action`, until the run ends. */
  async function answerAll(id: string, action: 'allow' | 'deny'): Promise<Run> {
    for (;;) {
      const run = await h.until(id, (r) => r.pending !== null || r.state !== 'running', 'a request or the end')
      if (!run.pending) return run
      const reply = run.pending.kind === 'approval' ? action : run.pending.kind === 'question' ? 'answer' : 'continue'
      await h.answer(id, run.pending.id, reply, 'fine')
    }
  }

  /** The elements of the latest page outline the model was given. */
  const listed = (): PageElement[] => seen.at(-1)!.elements
  /** The agent's tab over its own protocol session: what the user does with the browser's own controls, which no
   *  script of a page can do, is done through it. */
  const agentSession = (): any => (opened as any).tabs.agent.session

  return { h, fixtures, listed, agentSession, named, field, open, firstStop, pressFocused, answerAll }
}

export type World = NonNullable<Awaited<ReturnType<typeof pageWorld>>>
