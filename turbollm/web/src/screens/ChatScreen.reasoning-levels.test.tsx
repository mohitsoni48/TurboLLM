// The chat's reasoning-effort control follows the model the chat is pointed at: a linked host's model shows it
// (with the levels the host advertised) only when the host is new enough to advertise them, a local model as
// before. Same screen harness as ChatScreen.thinking-default.test.tsx.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../lib/api'
import type { ModelEntry } from '../lib/types'
import type { RemoteModelRow } from '../lib/remote-models'
import { useUiStore } from '../stores/ui'

// Rendering the real screen takes several seconds on a loaded CI box, which the default 5000 ms test
// timeout does not cover; the assertions themselves stay unchanged.
vi.setConfig({ testTimeout: 30_000 })

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
  })
  mockLibrary = []
  remoteRows = []
  useUiStore.setState({ remoteModelId: null })
  sysInfo = { os: 'android/arm64' }
  sent.length = 0
  statusResult = refusedForScope()
  createMutateAsync.mockClear()
})

/** What useStatus gives a remote-access token: the daemon's 403 for config:read, no data. */
function refusedForScope() {
  return { data: undefined, isError: true, error: new ApiError('forbidden', 'This access token is not allowed to do that.', 403) }
}

const loadedRow = (over: Partial<ModelEntry> = {}): Partial<ModelEntry> => ({
  key: 'qwen3-8b', name: 'Qwen3 8B', quant: 'Q8_0', incomplete: false, parseError: null,
  loaded: true, compatibleWithActiveEngine: true, ...over,
})

const QWEN_SAMPLING = { temperature: 0.6, topP: 0.95 }

let remoteRows: RemoteModelRow[] = []
let mockLibrary: Array<Partial<ModelEntry>> = []
let sysInfo: { os: string } | undefined = { os: 'android/arm64' }
const sent: unknown[][] = []
let statusResult: { data: unknown; isError: boolean; error: unknown } = refusedForScope()
const createMutateAsync = vi.fn((_vars: { modelKey: string }) => Promise.resolve({ id: 'new1' }))

vi.mock('../lib/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/queries')>()
  const { useQuery } = await import('@tanstack/react-query')
  return {
    ...actual,
    useStatus: () => statusResult,
    // A real query under the real key, so re-reading the list (invalidateQueries) shows what the
    // host has loaded by then. No refetchInterval: only the screen's own re-read asks again.
    useModels: () => useQuery({ queryKey: actual.queryKeys.models, queryFn: async () => ({ models: mockLibrary }) }),
    useModelActions: () => ({
      load: { mutate: vi.fn(), isPending: false },
      eject: { mutate: vi.fn(), isPending: false },
    }),
    useModelDetail: (key: string | null) => ({ data: key === 'qwen3-8b' ? { profile: { sampling: QWEN_SAMPLING } } : undefined }),
    useEngines: () => ({ data: undefined }),
    useSettings: () => ({ query: { data: undefined } }),
    useSysInfo: () => ({ data: sysInfo }),
    useChatAgents: () => ({ data: [] }),
    useBuiltinAgentOverrides: () => ({ data: {} }),
  }
})

vi.mock('../lib/chat-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-queries')>()
  return {
    ...actual,
    useConversation: () => ({ data: undefined }),
    useConversationMutations: () => {
      const idle = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false })
      return {
        create: { ...idle(), mutateAsync: createMutateAsync }, update: idle(), compact: idle(), deleteMsg: idle(),
        editMsg: idle(), regenerate: idle(), stop: idle(), undoCompaction: idle(),
      }
    },
  }
})

vi.mock('../lib/chat-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-api')>()
  // eslint-disable-next-line require-yield
  return { ...actual, sendMessage: async function* (...args: unknown[]) { sent.push(args); return } }
})

vi.mock('../lib/link-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/link-queries')>()
  return {
    ...actual,
    useLinks: () => ({ data: [{ id: 'link1', name: 'rig', status: 'online' }] }),
    useRemoteModels: () => ({ data: remoteRows }),
    useLinkStatus: () => ({ data: undefined }),
  }
})

vi.mock('../lib/agent-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/agent-api')>()
  return { ...actual, fetchSkills: () => Promise.resolve([]) }
})

vi.mock('../lib/useIsDesktop', () => ({ useIsDesktop: () => true }))
vi.mock('../lib/pdf-extract', () => ({ extractPdfText: vi.fn() }))
vi.mock('./chat/ConversationSidebar', () => ({ ConversationSidebar: () => null }))
vi.mock('./chat/ConversationSettingsDialog', () => ({ ConversationSettingsDialog: () => null }))
vi.mock('../components/ReasoningEffortSelect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/ReasoningEffortSelect')>()
  return { ...actual, ReasoningEffortSelect: ({ levels }: { levels?: unknown }) => <span>reasoning effort {JSON.stringify(levels ?? null)}</span> }
})
vi.mock('../components/ThinkingBudgetSlider', () => ({
  ThinkingBudgetSlider: ({ value, automatic }: { value: number; automatic?: boolean }) => <span>thinking budget {value}{automatic ? ' (auto)' : ''}</span>,
}))
vi.mock('./models/ModelDetailDialog', () => ({ ModelDetailDialog: () => null }))

vi.mock('../components/ModelLoadMenu', () => ({ ModelLoadMenu: () => null }))

async function renderScreen(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const { ChatScreen } = await import('./ChatScreen')
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: () => {} })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><ChatScreen /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const composer = () => screen.getByRole('textbox') as HTMLTextAreaElement
const sendButton = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement

const QWEN4_FIELDS = { reasoningEfforts: ['xhigh', 'high', 'low', 'off'], reasoningEffortDefault: 'high' }
const remoteRow = (over: Partial<RemoteModelRow['model']> = {}): RemoteModelRow => ({
  linkId: 'link1', machine: 'rig',
  model: { key: 'qwen4', name: 'Qwen4', quant: null, nativeCtx: null, vision: false, loaded: true, ...over },
})

describe('reasoning-effort control on a linked host model', () => {
  beforeEach(() => useUiStore.setState({ remoteModelId: 'rig/qwen4' }))

  it('shows the control with the host-advertised levels', async () => {
    remoteRows = [remoteRow(QWEN4_FIELDS)]
    mockLibrary = [loadedRow()]
    await renderScreen()
    await waitFor(() => expect(composer().placeholder).toBe('Message Qwen4'))
    expect(screen.getByText(/reasoning effort/)).toBeTruthy()
    expect(screen.getByText(/"defaultEffort":"high"/)).toBeTruthy()
    expect(screen.queryByText('thinking budget -1')).toBeNull()
  })

  it('shows the slider, not the control, for a host too old to advertise levels, even if the local model has it', async () => {
    remoteRows = [remoteRow()]
    mockLibrary = [loadedRow({ reasoningEffort: true })]
    await renderScreen()
    await waitFor(() => expect(composer().placeholder).toBe('Message Qwen4'))
    expect(screen.queryByText(/reasoning effort/)).toBeNull()
  })

  it('sends the stored level as is (the daemon fits it) and leaves storage alone', async () => {
    localStorage.setItem('tllm.reasoningEffort.default', 'medium')
    remoteRows = [remoteRow(QWEN4_FIELDS)]
    mockLibrary = [loadedRow()]
    await renderScreen()
    await waitFor(() => expect(composer().placeholder).toBe('Message Qwen4'))
    fireEvent.change(composer(), { target: { value: 'hello' } })
    fireEvent.click(sendButton())
    await waitFor(() => expect(sent.length).toBe(1))
    expect(sent[0]![7]).toBe('medium')
    expect(localStorage.getItem('tllm.reasoningEffort.default')).toBe('medium')
  })
})

describe('reasoning-effort control on a local model', () => {
  it('gets the levels of its own entry, and keeps the control for the old flag alone', async () => {
    mockLibrary = [loadedRow({ reasoningEffort: true, ...QWEN4_FIELDS })]
    await renderScreen()
    await waitFor(() => expect(composer().placeholder).toBe('Message Qwen3 8B'))
    expect(screen.getByText(/"efforts":\["xhigh","high","low","off"\]/)).toBeTruthy()
  })
})
