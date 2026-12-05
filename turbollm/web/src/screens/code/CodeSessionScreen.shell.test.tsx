// GitHub #52 item 4: the session screen names the session's shell, explains a shell that has gone
// missing, and says where an approved bash command will run. The REAL screen, with heavy children
// stubbed like CodeSessionScreen.test.tsx. The daemon is mocked at the fetch boundary (the shell
// routes do not exist yet in this branch), and the stream client is a fake that hands its handlers
// back so a test can deliver a frame.
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodeSessionClientHandlers, LiveState } from '../../lib/code-session-client'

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
  CodeTranscript: () => null,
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

const SHELL_GONE_MESSAGE = 'The shell "WSL: Arch" is not available on this computer.'
const BANNER = 'This session\'s shell (WSL: Arch) is no longer available. Reinstall it, or fork the session or start a new one with another shell.'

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

function startFakeDaemon(shell: { shell?: string; shellLabel?: string }) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/v1/code/sessions/sess-1') return json(200, sessionDetail(shell))
    if (url === '/api/v1/code/sessions/sess-1/exec') return json(409, { error: { code: 'shell_unavailable', message: SHELL_GONE_MESSAGE } })
    return new Response(null, { status: 204 })
  }))
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  streamHandlers = null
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

async function renderSession(shell: { shell?: string; shellLabel?: string }) {
  startFakeDaemon(shell)
  const { CodeSessionScreen } = await import('./CodeSessionScreen')
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/workspace/code/sess-1']}>
        <Routes>
          <Route path="/workspace/code/:sessionId" element={<CodeSessionScreen />} />
        </Routes>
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
    expect(await screen.findByText(BANNER)).toBeInTheDocument()
  })

  it('shows no shell banner for other turn errors', async () => {
    await renderSession({ shell: 'wsl:Arch', shellLabel: 'WSL: Arch' })
    act(() => { streamHandlers!.onTurnError('The model crashed.', 'run_error') })
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument()
  })

  it('explains a missing shell when a !command is refused with shell_unavailable', async () => {
    await renderSession({ shell: 'wsl:Arch', shellLabel: 'WSL: Arch' })
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('composer'), '!ls')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(BANNER)).toBeInTheDocument()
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
