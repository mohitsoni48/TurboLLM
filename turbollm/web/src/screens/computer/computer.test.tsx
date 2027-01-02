// The Computer tab, driven through <App/> over a fetch that stands in for the daemon. Elements are found by test ID
// (and controls by having a name), never by wording, except where the spec fixes the words.
//
// The daemon stand-in serves /api/v1/settings (experimental.computer) and /api/v1/computer as
// src/test-support/tests/computer-fakes.ts describes it. Its /events stream sends `event: computer` when something
// changed. Every other request answers 404.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TOOL_DEFINITIONS } from '../../../../src/computer/actions'
import { App } from '../../App'
import { Toaster } from '../../components/ui/sonner'

// The chat screen (where an unknown address lands) loads the PDF worker by URL, which a test never runs.
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const WAIT = { timeout: 4000 }
const step = (n: number, extra: Record<string, unknown> = {}) =>
  ({ n, action: 'click', target: `Target ${n}`, result: 'done', reason: `Reason ${n}`, picture: `${n}.png`, ...extra })
const run = (extra: Record<string, unknown> = {}) => ({
  id: 'r1', task: 'Read the news', model: 'Fixture Model', state: 'running', startedAt: Date.UTC(2026, 0, 2),
  endedAt: null, reason: null, answer: null, steps: [], pending: null, ...extra,
})
const approval = (extra: Record<string, unknown> = {}) => ({
  id: 'q1', kind: 'approval', site: 'https://shop.example/cart', target: 'Place order', risks: ['name'], picture: 'q1.png', ...extra,
})
const waiting = (pending: Record<string, unknown> = approval()) =>
  run({ state: pending.kind === 'approval' ? 'waiting_approval' : 'waiting_user', pending })

interface Daemon {
  enabled: boolean
  overview: Record<string, unknown>
  runs: ReturnType<typeof run>[]
  writes: { method: string; path: string; body: unknown }[]
  streams: ReadableStreamDefaultController<Uint8Array>[]
}
let daemon: Daemon

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

function computer(method: string, path: string): Response {
  if (path === '' && method === 'GET') {
    const active = daemon.runs.find((r) => r.state === 'running' || r.state.startsWith('waiting'))
    return json({ offered: true, startAvailable: true, texts: [], browser: { id: 'chrome' }, activeRun: active ?? null, ...daemon.overview })
  }
  if (path === '/events') {
    return new Response(new ReadableStream<Uint8Array>({ start: (c) => { daemon.streams.push(c) } }), {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }
  if (method === 'GET' && path.includes('/pictures/')) return new Response(new Blob(['png'], { type: 'image/png' }))
  if (method === 'GET' && path === '/runs') return json({ runs: daemon.runs })
  const one = /^\/runs\/([^/]+)$/.exec(path)
  if (method === 'GET' && one) {
    const found = daemon.runs.find((r) => r.id === one[1])
    return found ? json(found) : json({ error: { code: 'not_found', message: 'No such run.' } }, 404)
  }
  return json(method === 'POST' && path === '/runs' ? { id: 'r1' } : {})
}

const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost')
  const method = init?.method ?? 'GET'
  if (url.pathname === '/api/v1/settings') {
    return json({ experimental: { computer: daemon.enabled, routines: false, remoteAccess: false, turboLink: false, memory: false, sandbox: false, cloudDeploy: false } })
  }
  if (!url.pathname.startsWith('/api/v1/computer')) return json({ error: { code: 'not_found', message: 'Not here.' } }, 404)
  const path = url.pathname.slice('/api/v1/computer'.length)
  if (method !== 'GET') daemon.writes.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
  return computer(method, path)
})

/** Tells every open stream that something changed. */
async function announceChange(): Promise<void> {
  await act(async () => {
    for (const stream of daemon.streams) stream.enqueue(new TextEncoder().encode('event: computer\ndata: {"runId":"r1"}\n\n'))
  })
}

beforeEach(() => {
  daemon = { enabled: true, overview: {}, runs: [], writes: [], streams: [] }
  vi.stubGlobal('fetch', fakeFetch)
  URL.createObjectURL = () => 'blob:picture'
  URL.revokeObjectURL = () => {}
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Path() {
  return <span data-testid="path">{useLocation().pathname}</span>
}

function open(path = '/computer') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
        <Path />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const find = (id: string) => screen.findByTestId(id, undefined, WAIT)
const gone = (id: string) => expect(screen.queryByTestId(id)).toBeNull()
const wrote = (method: string, path: string) => daemon.writes.filter((w) => w.method === method && w.path === path)

/** A past-run list row, by the run's id. */
async function row(runId: string): Promise<HTMLElement> {
  const rows = await screen.findAllByTestId('computer-history-item', undefined, WAIT)
  const found = rows.find((r) => r.getAttribute('data-run') === runId)
  expect(found).toBeDefined()
  return found!
}

/** Opens a run from the list, as a user reading it would. */
async function showRun(user: UserEvent, runId: string, task: string): Promise<void> {
  await user.click(within(await row(runId)).getByText(task))
  await waitFor(() => expect(screen.getByTestId('computer-run')).toHaveTextContent(task), WAIT)
}

const openOptions = async (user: UserEvent) => user.click(await find('computer-options'))
const openRunMenu = async (user: UserEvent, runId: string) => user.click(within(await row(runId)).getByTestId('computer-run-menu'))

/** A menu item says it is unavailable with aria-disabled, a button with disabled. */
const unavailable = (control: HTMLElement) => control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true'

const stepRows = () => screen.queryAllByTestId('computer-step')
const stepNumbers = () => stepRows().map((s) => s.getAttribute('data-step'))
const stepToggle = (n: number) => within(stepRows()[n - 1]).getByTestId('computer-step-toggle')
const openStepNumbers = () =>
  stepRows().filter((s) => within(s).getByTestId('computer-step-toggle').getAttribute('aria-expanded') === 'true')
    .map((s) => s.getAttribute('data-step'))

/** Whether `first` comes before `second` in reading and keyboard order. */
const precedes = (first: Node, second: Node) => (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0

/** Tabs until `element` has focus: what a keyboard user can reach. */
async function tabTo(user: UserEvent, element: HTMLElement): Promise<void> {
  for (let i = 0; i < 80 && document.activeElement !== element; i++) await user.tab()
  expect(document.activeElement).toBe(element)
}

describe('availability', () => {
  it('CU-C-002.1 with the setting on, the main navigation has a Computer item', async () => {
    open('/models')
    expect((await screen.findAllByTestId('nav-computer', undefined, WAIT)).length).toBeGreaterThan(0)
  })

  it('CU-C-001.1 with the setting off there is no Computer item and the Computer address opens another screen', async () => {
    open('/computer')
    await find('computer-screen')
    cleanup()
    daemon.enabled = false
    open('/computer')
    await waitFor(() => expect(screen.getByTestId('path')).not.toHaveTextContent('/computer'), WAIT)
    gone('nav-computer')
    gone('computer-screen')
  })

  it('CU-C-002.2 the Computer screen shows a task box, the current run and a list of past runs', async () => {
    // No run is active: while one is, its controls take the task box's place (CU-C-031.2).
    daemon.runs = [run({ state: 'finished' }), run({ id: 'r0', state: 'finished', task: 'Older task' })]
    open()
    const screenEl = await find('computer-screen')
    expect(await within(screenEl).findByTestId('computer-task', undefined, WAIT)).toBeInTheDocument()
    expect(await within(screenEl).findByTestId('computer-run', undefined, WAIT)).toHaveTextContent('Read the news')
    expect(await within(screenEl).findByTestId('computer-history', undefined, WAIT)).toHaveTextContent('Older task')
  })

  it('CU-C-002.3 the Computer screen shows the text limits', async () => {
    open()
    expect(await find('computer-limits')).toHaveTextContent('Approvals catch common risky actions, not all of them. Watch the run.')
  })

  it('CU-C-003.1 with no model Start is unavailable and no-model is shown', async () => {
    daemon.overview = { startAvailable: false, texts: ['no-model'] }
    open()
    expect(await find('computer-notice-no-model')).toHaveTextContent('Load a model on this computer first.')
    expect(await find('computer-start')).toBeDisabled()
  })

  it('CU-C-004.1 with a non-vision model no-vision is shown and Start stays available', async () => {
    daemon.overview = { texts: ['no-vision'] }
    const user = userEvent.setup()
    open()
    expect(await find('computer-notice-no-vision')).toHaveTextContent('This model cannot see images.')
    await user.type(await find('computer-task'), 'Read the news')
    await user.click(await find('computer-start'))
    await waitFor(() => expect(wrote('POST', '/runs').map((w) => w.body)).toEqual([{ task: 'Read the news', target: 'browser' }]))
  })

  it('CU-C-006.1 with no supported browser Start is unavailable and no-browser is shown', async () => {
    daemon.overview = { startAvailable: false, texts: ['no-browser'], browser: null }
    open()
    expect(await find('computer-notice-no-browser')).toHaveTextContent('Install Google Chrome, Microsoft Edge or Chromium')
    expect(await find('computer-start')).toBeDisabled()
  })
})

describe('browser data', () => {
  it('CU-B-021 a screen task starts without a browser, and a browser task does not', async () => {
    daemon.overview = { startAvailable: false, texts: ['no-browser'], browser: null, screenAvailable: true }
    const user = userEvent.setup()
    open()
    const box = await find('computer-task')
    await waitFor(() => expect(box).toBeDisabled(), WAIT)
    await user.click(await find('computer-target-screen'))
    await user.type(await find('computer-task'), 'Tidy the note')
    await user.click(await find('computer-start'))
    await waitFor(() => expect(wrote('POST', '/runs').map((w) => w.body)).toEqual([{ task: 'Tidy the note', target: 'screen' }]), WAIT)
  })

  it('CU-B-022 without a model neither kind of task can start', async () => {
    daemon.overview = { startAvailable: false, texts: ['no-model'], screenAvailable: true }
    const user = userEvent.setup()
    open()
    await user.click(await find('computer-target-screen'))
    await waitFor(() => expect(screen.getByTestId('computer-task')).toBeDisabled(), WAIT)
    expect(screen.getByTestId('computer-start')).toBeDisabled()
  })

  const removed = { startAvailable: false, texts: ['browser-removed'], missingBrowser: 'edge' }

  it('CU-C-007.7 browser-removed names the missing browser and Start is unavailable', async () => {
    daemon.overview = removed
    open()
    expect(await find('computer-notice-browser-removed')).toHaveTextContent('Microsoft Edge')
    expect(await find('computer-start')).toBeDisabled()
  })

  it('CU-C-007.8 Clear browser data is offered in that state', async () => {
    daemon.overview = removed
    const user = userEvent.setup()
    open()
    await find('computer-notice-browser-removed')
    await user.click(await find('computer-clear-browser-data'))
    await user.click(await find('computer-clear-confirm'))
    await waitFor(() => expect(wrote('DELETE', '/browser-data')).toHaveLength(1))
  })

  it('CU-C-007.3 Clear browser data removes nothing until the user confirms', async () => {
    const user = userEvent.setup()
    open()
    await openOptions(user)
    await user.click(await find('computer-clear-browser-data'))
    await find('computer-clear-confirm')
    await user.keyboard('{Escape}')
    await waitFor(() => gone('computer-clear-confirm'))
    expect(wrote('DELETE', '/browser-data')).toHaveLength(0)
    await openOptions(user)
    await user.click(await find('computer-clear-browser-data'))
    await user.click(await find('computer-clear-confirm'))
    await waitFor(() => expect(wrote('DELETE', '/browser-data')).toHaveLength(1))
  })

  it('CU-C-007.4 Clear browser data is unavailable while a run is active', async () => {
    daemon.runs = [run()]
    const user = userEvent.setup()
    open()
    await find('computer-run')
    await openOptions(user)
    expect(unavailable(await find('computer-clear-browser-data'))).toBe(true)
  })
})

describe('the current run', () => {
  it('CU-C-009.1 a completed action appears as a step without a manual refresh', async () => {
    daemon.runs = [run()]
    open()
    await find('computer-run')
    gone('computer-step')
    daemon.runs = [run({ steps: [step(1)] })]
    await announceChange()
    expect(await find('computer-step')).toHaveTextContent('Target 1')
  })

  it('CU-C-009.2 a step shows the action, its target and its result; opening it shows the reason and the picture', async () => {
    daemon.runs = [run({ state: 'failed', reason: 'step-limit', steps: [step(1)] })]
    const user = userEvent.setup()
    open()
    const shown = within(await find('computer-step'))
    expect(shown.getByTestId('computer-step-action')).not.toBeEmptyDOMElement()
    expect(shown.getByTestId('computer-step-target')).toHaveTextContent('Target 1')
    expect(shown.getByTestId('computer-step-result')).not.toBeEmptyDOMElement()
    expect(shown.getByTestId('computer-step-toggle')).toHaveAttribute('aria-expanded', 'false')
    expect(shown.queryByTestId('computer-step-reason')).toBeNull()
    expect(shown.queryByTestId('computer-step-picture')).toBeNull()
    await user.click(shown.getByTestId('computer-step-toggle'))
    expect(shown.getByTestId('computer-step-reason')).toHaveTextContent('Reason 1')
    await waitFor(() => expect(shown.getByTestId('computer-step-picture').closest('img') ?? shown.getByTestId('computer-step-picture').querySelector('img')).toHaveAttribute('src', 'blob:picture'), WAIT)
  })

  it.each(TOOL_DEFINITIONS.map((d) => d.function.name).filter((name) => name !== 'finish'))(
    'CU-C-009.2 a %s step names its action in words, not by the tool name', async (tool) => {
      daemon.runs = [run({ steps: [step(1, { action: tool })] })]
      open()
      const shown = within(await find('computer-step')).getByTestId('computer-step-action')
      expect(shown).not.toBeEmptyDOMElement()
      expect(shown.textContent).not.toBe(tool)
    })

  it('CU-C-009.3 a tab opened or reloaded during a run shows all steps once and the current state', async () => {
    daemon.runs = [waiting()]
    daemon.runs[0].steps = [step(1), step(2), step(3)] as never
    for (let load = 0; load < 2; load++) {
      open()
      await find('computer-approval')
      await waitFor(() => expect(screen.getAllByTestId('computer-step').map((s) => s.getAttribute('data-step'))).toEqual(['1', '2', '3']), WAIT)
      expect(screen.getByTestId('computer-run-state')).not.toBeEmptyDOMElement()
      cleanup()
    }
  })

  it('CU-C-011.1 a finished run shows the final answer', async () => {
    daemon.runs = [run()]
    open()
    await find('computer-run')
    daemon.runs = [run({ state: 'finished', answer: 'The headline is about rain.' })]
    await announceChange()
    expect(await find('computer-run-answer')).toHaveTextContent('The headline is about rain.')
  })

  it('CU-C-011.2 a failed run shows the reason it failed', async () => {
    daemon.runs = [run()]
    open()
    await find('computer-run')
    daemon.runs = [run({ state: 'failed', reason: 'no-action' })]
    await announceChange()
    expect(await find('computer-run-reason')).toHaveTextContent('This model did not give usable actions.')
  })

  const noPicture = (n: number) => step(n, { picture: undefined })
  /** The active run now has these steps, and the screen has drawn them. */
  async function arrive(...steps: ReturnType<typeof step>[]): Promise<void> {
    daemon.runs = [run({ steps })]
    await announceChange()
    await waitFor(() => expect(stepNumbers()).toEqual(steps.map((s) => String(s.n))), WAIT)
  }

  it('CU-C-009.7 untouched, only the newest step of an active run that has a picture is open', async () => {
    daemon.runs = [run()]
    open()
    await find('computer-run')
    await arrive(noPicture(1))
    expect(openStepNumbers()).toEqual([])
    await arrive(noPicture(1), step(2))
    expect(openStepNumbers()).toEqual(['2'])
    await arrive(noPicture(1), step(2), noPicture(3))
    expect(openStepNumbers()).toEqual(['2'])
    await arrive(noPicture(1), step(2), noPicture(3), step(4))
    expect(openStepNumbers()).toEqual(['4'])
  })

  it('CU-C-009.8 after the user opens an earlier step, later steps do not change which steps are open', async () => {
    daemon.runs = [run()]
    const user = userEvent.setup()
    open()
    await find('computer-run')
    await arrive(step(1), step(2))
    await user.click(stepToggle(1))
    expect(openStepNumbers()).toEqual(['1', '2'])
    await arrive(step(1), step(2), step(3))
    await arrive(step(1), step(2), step(3), step(4))
    expect(openStepNumbers()).toEqual(['1', '2'])
  })

  it('CU-C-009.8 after the user closes the newest open step, no later step opens', async () => {
    daemon.runs = [run()]
    const user = userEvent.setup()
    open()
    await find('computer-run')
    await arrive(step(1), step(2))
    await user.click(stepToggle(2))
    expect(openStepNumbers()).toEqual([])
    await arrive(step(1), step(2), step(3))
    expect(openStepNumbers()).toEqual([])
  })

  // Today's screen already shows the answer as text; the chat-shaped reply must not start rendering it.
  it('characterisation: CU-C-011.4 markup in the final answer is shown as written and makes no link or picture', async () => {
    const answer = '[read](https://evil.example/a) ![p](https://evil.example/p.png) **bold** '
      + '<a href="https://evil.example/b">b</a><img src="https://evil.example/i.png"><script>window.pwned=1</script>'
    daemon.runs = [run({ state: 'finished', answer })]
    open()
    const shown = await find('computer-run-answer')
    expect(shown.textContent).toBe(answer)
    expect(shown.querySelector('a, img, script, strong')).toBeNull()
    expect(fakeFetch.mock.calls.map(([input]) => String(input)).filter((url) => url.includes('evil.example'))).toEqual([])
    expect((window as { pwned?: number }).pwned).toBeUndefined()
  })

  const RUN_ENDED = 'This run has ended. A new task starts fresh: the agent does not remember this one. The browser stays as you left it.'
  it.each(['finished', 'failed', 'stopped', 'interrupted'])('CU-C-011.5 a %s run shows the text run-ended', async (state) => {
    daemon.runs = [run({ state, reason: state === 'failed' ? 'no-action' : null })]
    open()
    expect(await find('computer-run-ended')).toHaveTextContent(RUN_ENDED)
  })

  it('CU-C-011.5 an active run does not show run-ended, and shows it once it ends', async () => {
    daemon.runs = [run()]
    open()
    await find('computer-run')
    gone('computer-run-ended')
    daemon.runs = [run({ state: 'stopped' })]
    await announceChange()
    expect(await find('computer-run-ended')).toHaveTextContent(RUN_ENDED)
  })

  it('CU-C-026.5 a finished run opens with its steps closed and its answer shown', async () => {
    daemon.runs = [run({ state: 'finished', answer: 'Rain.', steps: [step(1), step(2)] })]
    open()
    expect(await find('computer-steps-toggle')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByTestId('computer-run-answer')).toHaveTextContent('Rain.')
    expect(stepRows()).toEqual([])
  })

  it('CU-C-026.5 a run that finishes while watched closes its steps and shows its answer', async () => {
    daemon.runs = [run({ steps: [step(1)] })]
    open()
    await find('computer-step')
    daemon.runs = [run({ state: 'finished', answer: 'Rain.', steps: [step(1)] })]
    await announceChange()
    expect(await find('computer-run-answer')).toHaveTextContent('Rain.')
    expect(screen.getByTestId('computer-steps-toggle')).toHaveAttribute('aria-expanded', 'false')
    expect(stepRows()).toEqual([])
  })

  it.each(['failed', 'stopped', 'interrupted'])('CU-C-026.6 a %s run opens with its steps listed', async (state) => {
    daemon.runs = [run({ state, reason: state === 'failed' ? 'step-limit' : null, steps: [step(1), step(2)] })]
    open()
    expect(await find('computer-steps-toggle')).toHaveAttribute('aria-expanded', 'true')
    expect(stepNumbers()).toEqual(['1', '2'])
  })

  it('CU-C-031.1 a shown run reads as the task, then the steps, then the outcome', async () => {
    daemon.runs = [run({ state: 'failed', reason: 'no-action', answer: 'Partly read.', steps: [step(1)] })]
    open()
    const shown = within(await find('computer-run'))
    const task = shown.getByTestId('computer-run-task')
    expect(task).toHaveTextContent('Read the news')
    const only = await waitFor(() => shown.getByTestId('computer-step'), WAIT)
    expect(precedes(task, only)).toBe(true)
    expect(precedes(only, shown.getByTestId('computer-run-answer'))).toBe(true)
    expect(precedes(only, shown.getByTestId('computer-run-reason'))).toBe(true)
  })

  it('CU-C-024.5 leaving the Computer tab does not stop the run', async () => {
    daemon.runs = [run()]
    const user = userEvent.setup()
    const view = open()
    await find('computer-stop')
    await user.click(screen.getAllByRole('link', { name: /Models/ })[0])
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/models'))
    view.unmount()
    expect(daemon.writes).toEqual([])
  })
})

describe('the approval request', () => {
  it('CU-C-017.1 shows the site address, the target, the risk kind and the page picture', async () => {
    daemon.runs = [waiting()]
    open()
    const request = within(await find('computer-approval'))
    expect(request.getByTestId('computer-approval-site')).toHaveTextContent('https://shop.example/cart')
    expect(request.getByTestId('computer-approval-target')).toHaveTextContent('Place order')
    expect(request.getByTestId('computer-approval-risk')).not.toBeEmptyDOMElement()
    await waitFor(() => expect(request.getByTestId('computer-approval-picture')).toHaveAttribute('src', 'blob:picture'), WAIT)
  })

  it('CU-C-017.1 says TurboLLM cannot tell what an unclassified action would do', async () => {
    daemon.runs = [waiting(approval({ target: 'Unknown control', risks: ['unclassified'] }))]
    open()
    const request = within(await find('computer-approval'))
    expect(request.getByTestId('computer-approval-risk')).toHaveTextContent('TurboLLM cannot tell what this would do')
  })

  it('CU-C-017.2 masks the text for a sensitive field until the user reveals it', async () => {
    daemon.runs = [waiting(approval({ text: 'pw-7Qx!fixture', sensitive: true, risks: ['sensitive-field'] }))]
    const user = userEvent.setup()
    open()
    const request = await find('computer-approval')
    expect(request).not.toHaveTextContent('pw-7Qx!fixture')
    await user.click(within(request).getByTestId('computer-approval-reveal'))
    expect(within(request).getByTestId('computer-approval-text')).toHaveTextContent('pw-7Qx!fixture')
  })

  it('CU-C-015.6 Deny comes before Allow, by reading and by keyboard order', async () => {
    daemon.runs = [waiting()]
    const user = userEvent.setup()
    open()
    const request = within(await find('computer-approval'))
    const deny = request.getByTestId('computer-deny')
    const allow = request.getByTestId('computer-allow')
    expect(precedes(deny, allow)).toBe(true)
    await tabTo(user, deny)
    await user.tab()
    expect(document.activeElement).toBe(allow)
  })

  it('CU-C-017.5 the page picture in a request can be enlarged, and closing it answers nothing', async () => {
    daemon.runs = [waiting()]
    const user = userEvent.setup()
    open()
    const enlarge = within(await find('computer-approval')).getByTestId('computer-picture-enlarge')
    expect(enlarge).toHaveAccessibleName()
    await user.click(enlarge)
    const dialog = await find('computer-picture-dialog')
    await waitFor(() => expect(dialog.querySelector('img') ?? dialog.closest('img')).toHaveAttribute('src', 'blob:picture'), WAIT)
    await user.keyboard('{Escape}')
    await waitFor(() => gone('computer-picture-dialog'))
    expect(screen.getByTestId('computer-approval')).toBeInTheDocument()
    expect(daemon.writes).toEqual([])
  })

  it('CU-C-017.3 flags invisible and direction-changing characters in the shown values', async () => {
    daemon.runs = [waiting(approval({ target: 'Send\u202Etxt.exe', text: 'hi\u200Bthere' }))]
    open()
    const request = await find('computer-approval')
    const warnings = within(request).getAllByRole('alert').filter((a) => /hidden character/.test(a.textContent ?? ''))
    expect(warnings.length).toBeGreaterThan(0)
    expect(request.textContent).not.toContain('\u202E')
  })
})

describe('waiting and untrusted content', () => {
  it('CU-C-019.1 a notice that leads to Computer appears on another screen when the run starts waiting', async () => {
    daemon.runs = [run()]
    const user = userEvent.setup()
    open('/models')
    await find('path')
    daemon.runs = [waiting()]
    await announceChange()
    const notice = await screen.findByTestId('computer-waiting-toast', undefined, { timeout: 8000 })
    await user.click(within(notice).queryByRole('link') ?? within(notice).getByRole('button'))
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('/computer'))
  }, 15_000)

  it('CU-C-020.3 page content is shown as plain text and runs no script', async () => {
    const hostile = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>'
    daemon.runs = [waiting(approval({ target: hostile, text: hostile }))]
    daemon.runs[0].steps = [step(1, { target: hostile, reason: hostile, result: hostile })] as never
    open()
    expect(within(await find('computer-step')).getByTestId('computer-step-target')).toHaveTextContent(hostile)
    expect((await find('computer-approval')).querySelector('img[src="x"], script')).toBeNull()
    expect(document.querySelector('img[src="x"]')).toBeNull()
    expect((window as { pwned?: number }).pwned).toBeUndefined()
  })
})

describe('past runs', () => {
  const past = () => [
    run({ id: 'r2', task: 'Newer task', state: 'finished' }),
    run({
      id: 'r1', task: 'Older task', state: 'failed', reason: 'step-limit', startedAt: Date.UTC(2025, 4, 1),
      steps: [step(1), step(2, { decision: 'deny', result: 'denied' })],
    }),
  ]
  const items = () => screen.findAllByTestId('computer-history-item', undefined, WAIT)

  it('CU-C-026.1 lists task, state, model and date, newest first', async () => {
    daemon.runs = past()
    open()
    const rows = await items()
    expect(rows.map((r) => r.getAttribute('data-run'))).toEqual(['r2', 'r1'])
    expect(rows[1]).toHaveTextContent('Older task')
    expect(rows[1]).toHaveTextContent('Fixture Model')
    expect(rows[1]).toHaveTextContent(/failed/i)
    expect(rows[1]).toHaveTextContent(/2025|May/)
  })

  it.each([
    ['failed', 'step-limit', false],
    ['finished', null, true],
  ])('CU-C-026.2 a past %s run offers every step, decision and picture in order', async (state, reason, closed) => {
    daemon.runs = past()
    Object.assign(daemon.runs[1], { state, reason })
    const user = userEvent.setup()
    open()
    await showRun(user, 'r1', 'Older task')
    if (closed) await user.click(await find('computer-steps-toggle'))
    await waitFor(() => expect(stepNumbers()).toEqual(['1', '2']), WAIT)
    expect(stepRows()[1]).toHaveTextContent(/den(y|ied)/i)
    for (const n of [1, 2]) await user.click(stepToggle(n))
    await waitFor(() => expect(screen.getAllByTestId('computer-step-picture')).toHaveLength(2), WAIT)
  })

  it('CU-C-026.7 while a run is active the user can open and read a past run', async () => {
    daemon.runs = [run({ id: 'live', task: 'Live task' }), ...past()]
    const user = userEvent.setup()
    open()
    await showRun(user, 'r1', 'Older task')
    expect(screen.getByTestId('computer-run')).not.toHaveTextContent('Live task')
    expect(stepNumbers()).toEqual(['1', '2'])
    expect(daemon.writes).toEqual([])
  })

  it.each(['finished', 'failed', 'stopped', 'interrupted'])(
    'CU-C-026.8 "Run again" on a %s run puts its task in the task box and starts nothing', async (state) => {
      daemon.runs = [run({ state, task: 'Read the weather', reason: state === 'failed' ? 'no-action' : null })]
      const user = userEvent.setup()
      open()
      await user.click(await find('computer-run-again'))
      await waitFor(() => expect(screen.getByTestId('computer-task')).toHaveValue('Read the weather'), WAIT)
      expect(daemon.writes).toEqual([])
    })

  it('CU-C-026.8 "Run again" is unavailable while a run is active', async () => {
    daemon.runs = [run({ id: 'live', task: 'Live task' }), ...past()]
    const user = userEvent.setup()
    open()
    await showRun(user, 'r1', 'Older task')
    const again = await find('computer-run-again')
    expect(unavailable(again)).toBe(true)
    await user.click(again)
    expect(daemon.writes).toEqual([])
  })

  it('CU-C-027.1 deleting one run asks first', async () => {
    daemon.runs = past()
    const user = userEvent.setup()
    open()
    await openRunMenu(user, 'r1')
    await user.click(await find('computer-delete-run'))
    await find('computer-delete-confirm')
    await user.keyboard('{Escape}')
    await waitFor(() => gone('computer-delete-confirm'))
    expect(daemon.writes).toEqual([])
    await openRunMenu(user, 'r1')
    await user.click(await find('computer-delete-run'))
    await user.click(await find('computer-delete-confirm'))
    await waitFor(() => expect(wrote('DELETE', '/runs/r1')).toHaveLength(1))
  })

  it('CU-C-027.2 Delete all asks first', async () => {
    daemon.runs = past()
    const user = userEvent.setup()
    open()
    await items()
    await openOptions(user)
    await user.click(await find('computer-delete-all'))
    expect(daemon.writes).toEqual([])
    await user.click(await find('computer-delete-confirm'))
    await waitFor(() => expect(wrote('DELETE', '/runs')).toHaveLength(1))
  })

  it('CU-C-027.3 an active run cannot be deleted', async () => {
    daemon.runs = [run({ id: 'live' }), ...past()]
    const user = userEvent.setup()
    open()
    await openRunMenu(user, 'live')
    const remove = await find('computer-delete-run')
    expect(unavailable(remove)).toBe(true)
  })
})

describe('the active run behind a past one', () => {
  const past = () => run({ id: 'r0', task: 'Older task', state: 'finished', answer: 'Old answer.' })
  const live = (pending?: Record<string, unknown>) => ({ ...(pending ? waiting(pending) : run()), id: 'live', task: 'Live task' })
  const question = { id: 'q1', kind: 'question', question: 'Which account?' }
  const signIn = { id: 'q1', kind: 'continue', question: 'Sign in, then continue.' }
  const ANSWERING = ['computer-approval', 'computer-question', 'computer-allow', 'computer-deny', 'computer-continue', 'computer-answer']

  /** The past run is on screen while the live one runs. */
  async function reading(): Promise<UserEvent> {
    daemon.runs = [live(), past()]
    const user = userEvent.setup()
    open()
    await showRun(user, 'r0', 'Older task')
    return user
  }

  async function becomes(pending: Record<string, unknown>, state: RegExp): Promise<void> {
    daemon.runs = [live(pending), past()]
    await announceChange()
    await waitFor(() => expect(screen.getByTestId('computer-active-state')).toHaveTextContent(state), WAIT)
  }

  it.each([
    ['an approval', approval(), /approval/i],
    ['a question', question, /waiting for you/i],
    ['a request to continue', signIn, /waiting for you/i],
  ])('CU-C-031.4 %s arriving in the active run does not change which run is shown', async (_, pending, state) => {
    await reading()
    await becomes(pending, state)
    expect(screen.getByTestId('computer-run')).toHaveTextContent('Older task')
    expect(screen.getByTestId('computer-run')).not.toHaveTextContent('Live task')
  })

  it.each([
    ['approval', approval(), /approval/i, ['computer-approval', 'computer-allow', 'computer-deny']],
    ['question', question, /waiting for you/i, ['computer-question', 'computer-answer']],
    ['continue', signIn, /waiting for you/i, ['computer-question', 'computer-continue']],
  ])('CU-C-031.5 a pending %s can be answered only while its own run is shown', async (_, pending, state, controls) => {
    const user = await reading()
    await becomes(pending, state)
    for (const id of ANSWERING) gone(id)
    await user.keyboard('{Enter}')
    expect(daemon.writes).toEqual([])
    await user.click(screen.getByTestId('computer-view-active'))
    for (const id of controls) await find(id)
    expect(daemon.writes).toEqual([])
  })

  it('CU-C-031.3 a past run shows the active run\'s state and a View control that shows the active run', async () => {
    const user = await reading()
    expect(screen.getByTestId('computer-active-state')).toHaveTextContent(/working/i)
    const view = screen.getByTestId('computer-view-active')
    expect(view).toHaveTextContent('View')
    await user.click(view)
    await waitFor(() => expect(screen.getByTestId('computer-run')).toHaveTextContent('Live task'), WAIT)
    gone('computer-view-active')
  })

  it('CU-C-024.6 Stop stays on screen while a past run is shown and stops the active one', async () => {
    const user = await reading()
    await user.click(screen.getByTestId('computer-stop'))
    await waitFor(() => expect(wrote('POST', '/runs/live/stop')).toHaveLength(1))
    expect(screen.getByTestId('computer-run')).toHaveTextContent('Older task')
  })

  it('CU-C-030.2 a request in the active run is announced while a past run is shown', async () => {
    await reading()
    daemon.runs = [live(approval()), past()]
    await announceChange()
    await waitFor(() => expect(screen.getAllByRole('status').map((n) => n.textContent).join(' ')).toMatch(/Place order/), WAIT)
  })

  it('CU-C-030.5 going to the active run works by keyboard and has a name', async () => {
    const user = await reading()
    const view = screen.getByTestId('computer-view-active')
    expect(view).toHaveAccessibleName()
    await tabTo(user, view)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByTestId('computer-run')).toHaveTextContent('Live task'), WAIT)
  })
})

describe('what the page stores', () => {
  const stored = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, history.state, location.href])

  // Held in component state today; the composer must keep it that way.
  it('characterisation: CU-C-028.6 text typed in the task box is not stored', async () => {
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    const user = userEvent.setup()
    open()
    await user.type(await find('computer-task'), 'marker-task-unsent')
    expect(stored()).not.toContain('marker-task-unsent')
    cleanup()
    open()
    expect(await find('computer-task')).toHaveValue('')
    await user.type(screen.getByTestId('computer-task'), 'marker-task-sent')
    await user.click(screen.getByTestId('computer-start'))
    await waitFor(() => expect(wrote('POST', '/runs')).toHaveLength(1))
    expect(stored() + JSON.stringify(writes.mock.calls)).not.toContain('marker-task')
    writes.mockRestore()
  })

  it('characterisation: CU-C-028.6 text typed in the answer box is not stored, sent or not', async () => {
    daemon.runs = [waiting({ id: 'q1', kind: 'question', question: 'Which account?' })]
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    const user = userEvent.setup()
    open()
    await user.type(await find('computer-answer'), 'marker-answer')
    expect(stored()).not.toContain('marker-answer')
    cleanup()
    open()
    expect(await find('computer-answer')).toHaveValue('')
    await user.type(screen.getByTestId('computer-answer'), 'marker-answer{Enter}')
    await waitFor(() => expect(wrote('POST', '/runs/r1/requests/q1')).toHaveLength(1))
    expect(stored() + JSON.stringify(writes.mock.calls)).not.toContain('marker-answer')
    writes.mockRestore()
  })
})

describe('keyboard and screen reader', () => {
  const activate = async (user: UserEvent, id: string) => {
    const control = await find(id)
    expect(control).toHaveAccessibleName()
    await tabTo(user, control)
    await user.keyboard('{Enter}')
  }

  it('CU-C-030.1 Start is reachable and usable by keyboard and has a name', async () => {
    const user = userEvent.setup()
    open()
    const task = await find('computer-task')
    expect(task).toHaveAccessibleName()
    await user.type(task, 'Read the news')
    await activate(user, 'computer-start')
    await waitFor(() => expect(wrote('POST', '/runs')).toHaveLength(1))
  })

  it.each([
    ['Stop', 'computer-stop', approval(), '/runs/r1/stop', undefined],
    ['Allow', 'computer-allow', approval(), '/runs/r1/requests/q1', 'allow'],
    ['Deny', 'computer-deny', approval(), '/runs/r1/requests/q1', 'deny'],
    ['Continue', 'computer-continue', { id: 'q1', kind: 'continue', question: 'Sign in, then continue.' }, '/runs/r1/requests/q1', 'continue'],
  ])('CU-C-030.1 %s is reachable and usable by keyboard and has a name', async (_, id, pending, path, action) => {
    daemon.runs = [waiting(pending)]
    const user = userEvent.setup()
    open()
    await activate(user, id)
    await waitFor(() => expect(wrote('POST', path)).toHaveLength(1))
    if (action) expect(wrote('POST', path)[0].body).toMatchObject({ action })
  })

  it('CU-C-030.5 a step opens and closes by keyboard and its control has a name', async () => {
    daemon.runs = [run({ state: 'failed', reason: 'step-limit', steps: [step(1)] })]
    const user = userEvent.setup()
    open()
    await find('computer-step')
    const toggle = stepToggle(1)
    expect(toggle).toHaveAccessibleName()
    await tabTo(user, toggle)
    await user.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('CU-C-030.5 the list of past runs opens by keyboard with a button named Open runs, and a run is chosen', async () => {
    daemon.runs = [run({ id: 'r2', task: 'Newer task', state: 'finished' }), run({ id: 'r1', task: 'Older task', state: 'finished' })]
    const user = userEvent.setup()
    open()
    const opener = await find('computer-runs-open')
    expect(opener).toHaveAccessibleName('Open runs')
    await tabTo(user, opener)
    await user.keyboard('{Enter}')
    const choose = within(await row('r1')).getByRole('button', { name: /Older task/ })
    await tabTo(user, choose)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByTestId('computer-run')).toHaveTextContent('Older task'), WAIT)
  })

  it('CU-C-030.3 a repeating Enter in the answer box sends nothing, and the box takes no focus by itself', async () => {
    daemon.runs = [run()]
    const user = userEvent.setup()
    open()
    await find('computer-run')
    daemon.runs = [waiting({ id: 'q1', kind: 'question', question: 'Which account?' })]
    await announceChange()
    const box = await find('computer-answer')
    expect(document.activeElement).not.toBe(box)
    await user.type(box, 'the work one')
    expect(fireEvent.keyDown(box, { key: 'Enter', repeat: true })).toBe(false)
    expect(daemon.writes).toEqual([])
    await user.keyboard('{Enter}')
    await waitFor(() => expect(wrote('POST', '/runs/r1/requests/q1').map((w) => w.body)).toEqual([{ action: 'answer', text: 'the work one' }]))
  })

  /** Text a screen reader speaks without being asked. */
  const announced = () =>
    [...document.querySelectorAll('[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]')]
      .map((n) => n.textContent ?? '').join(' | ')

  it.each([
    ['a request', waiting(approval()), /Place order|approv|allow/i],
    ['a question', waiting({ id: 'q1', kind: 'question', question: 'Which account?' }), /Which account|question|waiting/i],
    ['an end state', run({ state: 'finished', answer: 'ok' }), /finished/i],
  ])('CU-C-030.2 %s is announced', async (_, after, words) => {
    daemon.runs = [run()]
    open()
    await find('computer-run')
    expect(announced()).not.toMatch(words)
    daemon.runs = [after]
    await announceChange()
    await waitFor(() => expect(announced()).toMatch(words), WAIT)
  })

  it('CU-C-030.3 a key held from before a request appeared does not answer it', async () => {
    daemon.runs = [run()]
    const user = userEvent.setup()
    open()
    await find('computer-run')
    await user.keyboard('[Space>]')
    daemon.runs = [waiting()]
    await announceChange()
    for (const id of ['computer-allow', 'computer-deny']) {
      const control = await find(id)
      expect(document.activeElement).not.toBe(control)
      control.focus()
      // A held Enter repeats on whatever has focus; a browser clicks unless the page cancels it.
      expect(fireEvent.keyDown(control, { key: 'Enter', repeat: true })).toBe(false)
      fireEvent.keyUp(control, { key: ' ' })
    }
    await user.keyboard('[/Space]')
    expect(daemon.writes).toEqual([])
    await user.keyboard('{Enter}')
    await waitFor(() => expect(wrote('POST', '/runs/r1/requests/q1')).toHaveLength(1))
  })
})
