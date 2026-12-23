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
    daemon.runs = [run(), run({ id: 'r0', state: 'finished', task: 'Older task' })]
    open()
    const screenEl = await find('computer-screen')
    expect(await within(screenEl).findByTestId('computer-task', undefined, WAIT)).toBeInTheDocument()
    expect(await within(screenEl).findByTestId('computer-run', undefined, WAIT)).toBeInTheDocument()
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
    await waitFor(() => expect(wrote('POST', '/runs').map((w) => w.body)).toEqual([{ task: 'Read the news' }]))
  })

  it('CU-C-006.1 with no supported browser Start is unavailable and no-browser is shown', async () => {
    daemon.overview = { startAvailable: false, texts: ['no-browser'], browser: null }
    open()
    expect(await find('computer-notice-no-browser')).toHaveTextContent('Install Google Chrome, Microsoft Edge or Chromium')
    expect(await find('computer-start')).toBeDisabled()
  })
})

describe('browser data', () => {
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
    await user.click(await find('computer-clear-browser-data'))
    await find('computer-clear-confirm')
    await user.keyboard('{Escape}')
    await waitFor(() => gone('computer-clear-confirm'))
    expect(wrote('DELETE', '/browser-data')).toHaveLength(0)
    await user.click(await find('computer-clear-browser-data'))
    await user.click(await find('computer-clear-confirm'))
    await waitFor(() => expect(wrote('DELETE', '/browser-data')).toHaveLength(1))
  })

  it('CU-C-007.4 Clear browser data is unavailable while a run is active', async () => {
    daemon.runs = [run()]
    open()
    await find('computer-run')
    await waitFor(async () => expect(await find('computer-clear-browser-data')).toBeDisabled(), WAIT)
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

  it('CU-C-009.2 a step shows the action, its target, its result, the reason and the picture', async () => {
    daemon.runs = [run({ steps: [step(1)] })]
    open()
    const shown = within(await find('computer-step'))
    expect(shown.getByTestId('computer-step-action')).not.toBeEmptyDOMElement()
    expect(shown.getByTestId('computer-step-target')).toHaveTextContent('Target 1')
    expect(shown.getByTestId('computer-step-result')).not.toBeEmptyDOMElement()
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

  it('CU-C-026.2 opening a past run shows every step, decision and picture in order', async () => {
    daemon.runs = past()
    const user = userEvent.setup()
    open()
    await user.click(within((await items())[1]).getByText('Older task'))
    await waitFor(() => expect(screen.getAllByTestId('computer-step').map((s) => s.getAttribute('data-step'))).toEqual(['1', '2']), WAIT)
    const second = screen.getAllByTestId('computer-step')[1]
    expect(second).toHaveTextContent(/den(y|ied)/i)
    expect(screen.getAllByTestId('computer-step-picture')).toHaveLength(2)
  })

  it('CU-C-027.1 deleting one run asks first', async () => {
    daemon.runs = past()
    const user = userEvent.setup()
    open()
    await user.click(within((await items())[1]).getByTestId('computer-delete-run'))
    await find('computer-delete-confirm')
    await user.keyboard('{Escape}')
    expect(daemon.writes).toEqual([])
    await user.click(within((await items())[1]).getByTestId('computer-delete-run'))
    await user.click(await find('computer-delete-confirm'))
    await waitFor(() => expect(wrote('DELETE', '/runs/r1')).toHaveLength(1))
  })

  it('CU-C-027.2 Delete all asks first', async () => {
    daemon.runs = past()
    const user = userEvent.setup()
    open()
    await items()
    await user.click(await find('computer-delete-all'))
    expect(daemon.writes).toEqual([])
    await user.click(await find('computer-delete-confirm'))
    await waitFor(() => expect(wrote('DELETE', '/runs')).toHaveLength(1))
  })

  it('CU-C-027.3 an active run cannot be deleted', async () => {
    daemon.runs = [run({ id: 'live' }), ...past()]
    open()
    await waitFor(async () => expect((await items()).length).toBeGreaterThanOrEqual(2), WAIT)
    for (const row of await items()) {
      if (row.getAttribute('data-run') !== 'live') continue
      const button = within(row).queryByTestId('computer-delete-run')
      if (button) expect(button).toBeDisabled()
    }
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
