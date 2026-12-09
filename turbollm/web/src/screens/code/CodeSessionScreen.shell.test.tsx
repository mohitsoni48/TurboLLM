// GitHub #52 item 4: the session screen names the session's shell, explains a shell that has gone
// missing, and says where an approved bash command will run. The REAL screen, with heavy children
// stubbed like CodeSessionScreen.test.tsx. The daemon is mocked at the fetch boundary (the shell
// routes do not exist yet in this branch), and the stream client is a fake that hands its handlers
// back so a test can deliver a frame.
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodeSessionClientHandlers, LiveState } from '../../lib/code-session-client'
import { toast } from '../../components/ui/sonner'

let streamHandlers: CodeSessionClientHandlers | null = null
vi.mock('../../lib/code-session-client', () => ({
  CodeSessionClient: class {
    constructor(_sessionId: string, handlers: CodeSessionClientHandlers) { streamHandlers = handlers }
    get isActive() { return false }
    connect = vi.fn()
    abort = vi.fn()
  },
}))

vi.mock('../../lib/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/queries')>()
  return {
    ...actual,
    useStatus: () => ({ data: { engine: { state: 'running' } } }),
    useModels: () => ({ data: { models: [] } }),
    useModelActions: () => ({
      load: { mutate: vi.fn(), isPending: false },
      eject: { mutate: vi.fn(), isPending: false },
    }),
  }
})
vi.mock('../../lib/agent-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/agent-api')>()
  return { ...actual, fetchSkills: () => Promise.resolve([]) }
})
vi.mock('../../lib/useIsDesktop', () => ({ useIsDesktop: () => true }))
vi.mock('../chat/ConversationSidebar', () => ({ ConversationSidebar: () => null }))
vi.mock('./CodeResourcesHeader', () => ({ CodeResourcesHeader: () => null }))
vi.mock('./CodeGitDialog', () => ({ CodeGitDialog: () => null }))
vi.mock('../models/ModelDetailDialog', () => ({ ModelDetailDialog: () => null }))
vi.mock('../engines/FsBrowser', () => ({ FsBrowser: () => null }))
vi.mock('../chat/ToolApprovalBar', () => ({
  ToolApprovalBar: (props: { pending: { name: string } }) => <div>Approve {props.pending.name}</div>,
}))
vi.mock('./CodeTranscript', () => ({
  CodeTranscript: (props: { onFork?: (messageId: string) => void }) => (
    props.onFork ? <button type="button" onClick={() => props.onFork!('m1')}>Fork from here</button> : null
  ),
  CodeTranscriptSkeleton: () => null,
  TodoChecklist: () => null,
}))
vi.mock('./CodeComposer', () => ({
  CodeComposer: (props: { value: string; onValueChange: (v: string) => void; onSubmit: () => void }) => (
    <div>
      <textarea aria-label="composer" value={props.value} onChange={(e) => props.onValueChange(e.target.value)} />
      <button type="button" onClick={() => props.onSubmit()}>Send</button>
    </div>
  ),
}))
vi.mock('./TerminalView', async () => {
  const { forwardRef } = await import('react')
  return { TerminalView: forwardRef(() => null) }
})
vi.mock('./TerminalToolbar', () => ({ TerminalToolbar: () => null }))
vi.mock('../../components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

// The daemon's own wording; the banner must show it as sent, not a sentence of the client's.
const SHELL_GONE_MESSAGE = 'This session\'s shell (WSL: Arch) is no longer available. Reinstall it, or fork the session and pick another shell for the fork.'
const FORK_REFUSAL = 'The shell WSL: Arch is gone (fork refusal from the daemon).'

const WSL_ARCH = { shell: 'wsl:Arch', shellLabel: 'WSL: Arch' }

const SHELLS = {
  shells: [
    { ref: 'auto', label: 'Automatic', family: 'auto', os: 'Windows' },
    { ref: 'git-bash', label: 'Git Bash', family: 'posix', os: 'Windows', detail: 'C:\\Program Files\\Git\\bin\\bash.exe' },
  ],
  default: 'auto',
  defaultAvailable: true,
  canUseCustom: true,
}

/** How the daemon answers a fork that names no shell: it creates the fork, or refuses because the inherited shell is gone. */
type ForkAnswer = 'created' | 'shell_unavailable'

/** How the daemon answers a turn or a `!command`: refused because the shell is gone, refused because shell detection
 *  timed out (retryable), or accepted. */
type RunAnswer = 'shell_unavailable' | 'shell_detection_incomplete' | 'accepted'
const DETECTION_TIMED_OUT_MESSAGE = 'Shell detection timed out; try again.'
let runAnswer: RunAnswer = 'shell_unavailable'

interface SentRequest { url: string; method: string; body: Record<string, unknown> | undefined }

let sent: SentRequest[] = []

function forkRequests(): SentRequest[] {
  return sent.filter((r) => r.url === '/api/v1/code/sessions/sess-1/fork')
}

function sessionDetail(shell: { shell?: string; shellLabel?: string }) {
  const now = new Date().toISOString()
  return {
    session: {
      id: 'sess-1', convId: 'conv-1', title: 'Fix the bug', status: 'review', branch: 'main', when: 'now',
      add: 0, del: 0, mode: 'ask', createdAt: now, repoRoot: '/repo', codeAgent: 'turbollm', ...shell,
    },
    conversation: {
      id: 'conv-1', title: 'Fix the bug', systemPrompt: '', modelKey: 'model-a', sampling: {}, expertMode: false,
      messages: [
        { id: 'm1', convId: 'conv-1', seq: 1, role: 'user', content: 'fix the bug', reasoning: '', attachments: [], textAttachments: [], toolCalls: [], stats: {}, createdAt: now, variantGroup: null, isActive: true },
        { id: 'm2', convId: 'conv-1', seq: 2, role: 'assistant', content: 'done', reasoning: '', attachments: [], textAttachments: [], toolCalls: [], stats: {}, createdAt: now, variantGroup: null, isActive: true },
      ],
    },
    doc: null, running: false, queued: [], compacting: false, todos: [], hasAgentsMd: { project: false, global: false },
  }
}

function startFakeDaemon(shell: { shell?: string; shellLabel?: string }, forkAnswer: ForkAnswer) {
  sent = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(init.body as string) : undefined
    sent.push({ url, method: init?.method ?? 'GET', body })
    if (url === '/api/v1/code/sessions/sess-1' || url === '/api/v1/code/sessions/sess-2') return json(200, sessionDetail(shell))
    if (url === '/api/v1/code/sessions/sess-1/exec') return runResponse({ ok: true, command: 'ls', output: 'a.txt', exitCode: 0, timedOut: false, truncated: false })
    if (url === '/api/v1/code/sessions/sess-1/messages') return runResponse({ ok: true, queued: false, steered: false, userMessageId: 'm3' })
    if (url === '/api/v1/code/sessions/sess-1/fork') return forkResponse(forkAnswer, body)
    if (url.startsWith('/api/v1/code/shells')) return json(200, SHELLS)
    return new Response(null, { status: 204 })
  }))
}

function runResponse(accepted: unknown) {
  if (runAnswer === 'shell_unavailable') return json(409, { error: { code: 'shell_unavailable', message: SHELL_GONE_MESSAGE } })
  if (runAnswer === 'shell_detection_incomplete') return json(503, { error: { code: 'shell_detection_incomplete', message: DETECTION_TIMED_OUT_MESSAGE } })
  return json(202, accepted)
}

function forkResponse(forkAnswer: ForkAnswer, body: { shell?: string }) {
  const inheritsGoneShell = forkAnswer === 'shell_unavailable' && body.shell === undefined
  if (inheritsGoneShell) return json(400, { error: { code: 'shell_unavailable', message: FORK_REFUSAL } })
  return json(201, { sessionId: 'sess-2', convId: 'conv-2' })
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  streamHandlers = null
  runAnswer = 'shell_unavailable'
  vi.mocked(toast.error).mockClear()
  // jsdom has no scrolling; a live turn scrolls the transcript to its end.
  Element.prototype.scrollTo = vi.fn()
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
  })
})

function CurrentPath() {
  return <output data-testid="current-path">{useLocation().pathname}</output>
}

async function renderSession(shell: { shell?: string; shellLabel?: string }, forkAnswer: ForkAnswer = 'created') {
  startFakeDaemon(shell, forkAnswer)
  const { CodeSessionScreen } = await import('./CodeSessionScreen')
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/workspace/code/sess-1']}>
        <Routes>
          <Route path="/workspace/code/:sessionId" element={<CodeSessionScreen />} />
        </Routes>
        <CurrentPath />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByText('Fix the bug')
  await waitFor(() => expect(streamHandlers).not.toBeNull())
}

function awaitingApproval(toolName: string): LiveState {
  return {
    assistantId: 'm3', content: '', reasoning: '',
    timeline: [{ kind: 'tool', call: { id: 't1', name: toolName, args: { command: 'ls' }, status: 'awaiting_approval' } }],
  }
}

describe('CodeSessionScreen — the session\'s shell', () => {
  it('shows a chip naming a chosen shell', async () => {
    await renderSession({ shell: 'wsl:Arch', shellLabel: 'WSL: Arch' })
    expect(screen.getByTitle('Shell: WSL: Arch')).toHaveTextContent('WSL: Arch')
  })

  it('shows no chip for an Automatic session', async () => {
    await renderSession({ shell: 'auto', shellLabel: 'Automatic' })
    expect(screen.queryByTitle(/^Shell:/)).not.toBeInTheDocument()
  })

  it('explains a missing shell when a turn fails with shell_unavailable', async () => {
    await renderSession({ shell: 'wsl:Arch', shellLabel: 'WSL: Arch' })
    act(() => { streamHandlers!.onTurnError(SHELL_GONE_MESSAGE, 'shell_unavailable') })
    expect(await screen.findByText(SHELL_GONE_MESSAGE)).toBeInTheDocument()
  })

  it('shows no shell banner for other turn errors', async () => {
    await renderSession({ shell: 'wsl:Arch', shellLabel: 'WSL: Arch' })
    act(() => { streamHandlers!.onTurnError('The model crashed.', 'run_error') })
    expect(screen.queryByText(SHELL_GONE_MESSAGE)).not.toBeInTheDocument()
  })

  it('explains a missing shell when a !command is refused with shell_unavailable', async () => {
    await renderSession({ shell: 'wsl:Arch', shellLabel: 'WSL: Arch' })
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('composer'), '!ls')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(SHELL_GONE_MESSAGE)).toBeInTheDocument()
  })

  it('explains a missing shell when a turn is refused with shell_unavailable (QA F-1)', async () => {
    await renderSession({ shell: 'wsl:Arch', shellLabel: 'WSL: Arch' })
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('composer'), 'next step')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(SHELL_GONE_MESSAGE)).toBeInTheDocument()
  })

  it('drops the missing-shell banner once a turn is accepted again (review 2 m1)', async () => {
    await renderSession(WSL_ARCH)
    act(() => { streamHandlers!.onTurnError(SHELL_GONE_MESSAGE, 'shell_unavailable') })
    await screen.findByText(SHELL_GONE_MESSAGE)
    runAnswer = 'accepted'
    await submit('next step')
    await waitFor(() => expect(screen.queryByText(SHELL_GONE_MESSAGE)).not.toBeInTheDocument())
  })

  it('drops the missing-shell banner once a !command runs again (review 2 m1)', async () => {
    await renderSession(WSL_ARCH)
    act(() => { streamHandlers!.onTurnError(SHELL_GONE_MESSAGE, 'shell_unavailable') })
    await screen.findByText(SHELL_GONE_MESSAGE)
    runAnswer = 'accepted'
    await submit('!!ls')
    await waitFor(() => expect(screen.queryByText(SHELL_GONE_MESSAGE)).not.toBeInTheDocument())
  })

  it('drops the missing-shell banner when a turn starts (review 2 m1)', async () => {
    await renderSession(WSL_ARCH)
    act(() => { streamHandlers!.onTurnError(SHELL_GONE_MESSAGE, 'shell_unavailable') })
    await screen.findByText(SHELL_GONE_MESSAGE)
    act(() => { streamHandlers!.onTurnStart() })
    await waitFor(() => expect(screen.queryByText(SHELL_GONE_MESSAGE)).not.toBeInTheDocument())
  })

  it('shows a timed-out shell detection as a toast to retry, not as the missing-shell banner', async () => {
    await renderSession(WSL_ARCH)
    runAnswer = 'shell_detection_incomplete'
    await submit('next step')
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(DETECTION_TIMED_OUT_MESSAGE))
    expect(screen.queryByText(DETECTION_TIMED_OUT_MESSAGE)).not.toBeInTheDocument()
  })

  it('says where an approved bash command will run', async () => {
    await renderSession({ shell: 'wsl:Arch', shellLabel: 'WSL: Arch' })
    act(() => { streamHandlers!.onLive(awaitingApproval('bash')) })
    expect(await screen.findByText('Approve bash')).toBeInTheDocument()
    expect(screen.getByText('runs in WSL: Arch')).toBeInTheDocument()
  })

  it('adds nothing to the approval of a tool other than bash', async () => {
    await renderSession({ shell: 'wsl:Arch', shellLabel: 'WSL: Arch' })
    act(() => { streamHandlers!.onLive(awaitingApproval('edit')) })
    expect(await screen.findByText('Approve edit')).toBeInTheDocument()
    expect(screen.queryByText(/^runs in /)).not.toBeInTheDocument()
  })

  it('adds nothing to a bash approval in an Automatic session', async () => {
    await renderSession({ shell: 'auto', shellLabel: 'Automatic' })
    act(() => { streamHandlers!.onLive(awaitingApproval('bash')) })
    expect(await screen.findByText('Approve bash')).toBeInTheDocument()
    expect(screen.queryByText(/^runs in /)).not.toBeInTheDocument()
  })
})

async function submit(text: string) {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('composer'), text)
  await user.click(screen.getByRole('button', { name: 'Send' }))
}

async function clickForkFromHere() {
  await userEvent.setup().click(screen.getByRole('button', { name: 'Fork from here' }))
}

async function pickShellInDialog(dialog: HTMLElement, label: string) {
  const user = userEvent.setup()
  within(dialog).getByRole('button', { name: 'Shell' }).focus()
  await user.keyboard('{Enter}')
  await user.click(await screen.findByRole('menuitem', { name: label }))
}

describe('CodeSessionScreen — forking a session whose shell is gone', () => {
  it('forks in one click, inheriting the shell, while the shell is available', async () => {
    await renderSession(WSL_ARCH)

    await clickForkFromHere()

    await waitFor(() => expect(screen.getByTestId('current-path')).toHaveTextContent('/workspace/code/sess-2'))
    expect(forkRequests().map((r) => r.body)).toEqual([{ messageId: 'm1' }])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('asks for another shell instead of forking when the shell is known gone', async () => {
    await renderSession(WSL_ARCH)
    act(() => { streamHandlers!.onTurnError(SHELL_GONE_MESSAGE, 'shell_unavailable') })

    await clickForkFromHere()

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/shell is no longer available/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Fork' })).toBeDisabled()
    expect(forkRequests()).toHaveLength(0)
  })

  it('forks in one click again once the shell has worked since it was reported gone (review 2 m1)', async () => {
    await renderSession(WSL_ARCH)
    act(() => { streamHandlers!.onTurnError(SHELL_GONE_MESSAGE, 'shell_unavailable') })
    runAnswer = 'accepted'
    await submit('next step')
    await waitFor(() => expect(screen.queryByText(SHELL_GONE_MESSAGE)).not.toBeInTheDocument())

    await clickForkFromHere()

    await waitFor(() => expect(screen.getByTestId('current-path')).toHaveTextContent('/workspace/code/sess-2'))
    expect(forkRequests().map((r) => r.body)).toEqual([{ messageId: 'm1' }])
  })

  it('forks into the shell picked in the dialog and opens the fork', async () => {
    await renderSession(WSL_ARCH)
    act(() => { streamHandlers!.onTurnError(SHELL_GONE_MESSAGE, 'shell_unavailable') })
    await clickForkFromHere()
    const dialog = await screen.findByRole('dialog')

    await pickShellInDialog(dialog, 'Git Bash')
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Fork' }))

    await waitFor(() => expect(screen.getByTestId('current-path')).toHaveTextContent('/workspace/code/sess-2'))
    expect(forkRequests().map((r) => r.body)).toEqual([{ messageId: 'm1', shell: 'git-bash' }])
  })

  it('asks for another shell when a one-click fork is refused with shell_unavailable', async () => {
    await renderSession(WSL_ARCH, 'shell_unavailable')

    await clickForkFromHere()

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'Fork' })).toBeDisabled()
    expect(screen.getByText(FORK_REFUSAL)).toBeInTheDocument()
    expect(forkRequests().map((r) => r.body)).toEqual([{ messageId: 'm1' }])
  })
})
