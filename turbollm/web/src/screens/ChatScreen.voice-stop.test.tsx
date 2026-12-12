// Stop, Esc and the mic go through the conversation controller while the mode is on (plan P3a-13, arch 2.13), and
// are reachable for the whole reply: while it is written and while it is still read after the stream ended (QG-1).
// The conversation hook is a stand-in: what is tested is what the screen asks of it.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../lib/api'
import type { ModelEntry } from '../lib/types'
import { VOICE_VIEW_OFF, voiceView } from '../lib/voice/voice-view'
import { useVoiceStore } from '../stores/voice'
import { quietOrb } from './chat/voice/voice-test-support'

vi.setConfig({ testTimeout: 30_000 })

let conversationActive = false
let conversationPhase: 'idle' | 'listening' | 'generating' | 'speaking' | 'ducked' | 'confirming' = 'listening'
const emitConversation = vi.fn()
const interruptConversation = vi.fn()
const disableConversation = vi.fn()
const enableConversation = vi.fn()
const conversationLevel = vi.fn((): AnalyserNode | null => null)
vi.mock('./chat/useConversationMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./chat/useConversationMode')>()
  return {
    ...actual,
    useConversationMode: () => ({
      active: conversationActive,
      phase: conversationActive ? conversationPhase : 'idle',
      enable: enableConversation,
      disable: disableConversation,
      interrupt: interruptConversation,
      emit: emitConversation,
      handsFree: () => conversationActive,
      level: conversationLevel,
    }),
  }
})
vi.mock('./chat/VoiceBar', () => ({ VoiceBar: () => <div data-testid="voice-bar" /> }))

/** A reply that starts and then runs until it is aborted; its abort signal is kept to see whether it was stopped. */
let streamSignal: AbortSignal | null = null
async function* hangingStream(signal: AbortSignal) {
  streamSignal = signal
  yield { event: 'meta', data: { assistantMessageId: 'a1', userMessageId: 'u1' } }
  await new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
}

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
  })
  quietOrb()
  mockLibrary = [loadedRow()]
  sysInfo = { os: 'linux/x64' }
  sent.length = 0
  statusResult = refusedForScope()
  customAgents = [WRITER]
  settingsData = undefined
  conv = { ...BASE_CONV }
  conversationActive = false
  conversationPhase = 'listening'
  emitConversation.mockClear()
  trackSpy.mockClear()
  interruptConversation.mockClear()
  disableConversation.mockClear()
  enableConversation.mockClear()
  act(() => useVoiceStore.setState({ conversation: true, overlayCollapsed: false }))
})

afterEach(() => {
  act(() => voiceView.patch(VOICE_VIEW_OFF))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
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

let mockLibrary: Array<Partial<ModelEntry>> = []
let sysInfo: { os: string } | undefined = { os: 'linux/x64' }
const sent: unknown[][] = []
let statusResult: { data: unknown; isError: boolean; error: unknown } = refusedForScope()
const createMutateAsync = vi.fn((_vars: { modelKey: string }) => Promise.resolve({ id: 'new1' }))
const updateMutateAsync = vi.fn((_vars: Record<string, unknown>) => Promise.resolve<Record<string, unknown>>({}))
const trackSpy = vi.fn()
const listMemoryFactsMock = vi.fn(() => Promise.resolve({ facts: [{ factText: 'likes tea' }] }))
const fetchSysInfoMock = vi.fn(() => Promise.resolve({ gpus: [{ name: 'RTX 3050', vramMb: 6144 }], ramMB: 16384, os: 'win32', cpu: 'x', cores: 8 }))

const WRITER = { id: 'writer', name: 'Writer', description: 'Drafts prose', systemPrompt: 'You write.', skillIds: ['s-write'], tools: ['web_search'] }
let customAgents: Array<typeof WRITER> = [WRITER]
let settingsData: { autoMemoryEnabled?: boolean } | undefined

const BASE_CONV = {
  id: 'c1', title: 'A chat', systemPrompt: '', modelKey: 'qwen3-8b', sampling: {}, expertMode: false,
  skillIds: ['s-write', 'user-picked'], allowedTools: ['web_search'], preserveThinking: true,
  messages: [
    { id: 'm1', role: 'user', content: 'hello', toolCalls: [], createdAt: '2026-11-15T00:00:00Z' },
    { id: 'm2', role: 'assistant', content: 'hi there', toolCalls: [], createdAt: '2026-11-15T00:00:01Z', stats: { ctxUsed: 10, ctxMax: 8192 } },
  ],
}
let conv: Record<string, unknown> = { ...BASE_CONV }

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
    useSettings: () => ({ query: { data: settingsData } }),
    useSysInfo: () => ({ data: sysInfo }),
    useChatAgents: () => ({ data: customAgents }),
    useBuiltinAgentOverrides: () => ({ data: {} }),
  }
})

vi.mock('../lib/chat-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-queries')>()
  return {
    ...actual,
    useConversation: () => ({ data: conv }),
    useConversationMutations: () => {
      const idle = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false })
      return {
        create: { ...idle(), mutateAsync: createMutateAsync }, update: { ...idle(), mutateAsync: updateMutateAsync }, compact: idle(), deleteMsg: idle(),
        editMsg: idle(), regenerate: idle(), stop: idle(), undoCompaction: idle(),
      }
    },
  }
})

vi.mock('../lib/chat-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-api')>()
  return {
    ...actual,
    sendMessage: (...args: unknown[]) => { sent.push(args); return hangingStream(args[2] as AbortSignal) },
    listMemoryFacts: () => listMemoryFactsMock(),
    fetchSysInfo: () => fetchSysInfoMock(),
  }
})

vi.mock('../lib/link-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/link-queries')>()
  return {
    ...actual,
    useLinks: () => ({ data: [] }),
    useRemoteModels: () => ({ data: [] }),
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
  return { ...actual, ReasoningEffortSelect: () => <span>reasoning effort</span> }
})
vi.mock('../components/ThinkingBudgetSlider', () => ({
  ThinkingBudgetSlider: ({ value, automatic }: { value: number; automatic?: boolean }) => <span>thinking budget {value}{automatic ? ' (auto)' : ''}</span>,
}))
vi.mock('./models/ModelDetailDialog', () => ({ ModelDetailDialog: () => null }))

vi.mock('../components/ModelLoadMenu', () => ({ ModelLoadMenu: () => null }))
vi.mock('../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/api')>()), track: (...a: unknown[]) => trackSpy(...a) }))

async function renderScreen() {
  const { ChatScreen } = await import('./ChatScreen')
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: () => {} })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/workspace/chat/c1']}>
        <Routes><Route path="/workspace/chat/:convId" element={<ChatScreen />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function composerReady() {
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).placeholder).toBe('Message Qwen3 8B'))
}

async function sendText(text: string) {
  const ta = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(ta, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(ta, { key: 'Enter' }) })
}

const stopButton = () => screen.queryByTitle('Stop generation (Esc)')
const pressEscape = () => act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }) })

describe('ChatScreen: Stop, Esc and the mic in a voice conversation', () => {
  it('while a reply streams, the mic stays usable and its tap interrupts through the controller', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    conversationPhase = 'generating' // the controller sent this turn: its reply streams
    await sendText('hello again')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    const mic = screen.getByRole('button', { name: 'Record a voice message' })
    expect(mic).toBeEnabled()
    fireEvent.click(mic)
    expect(interruptConversation).toHaveBeenCalledTimes(1)
  })

  it('while a reply streams, Stop and Esc tell the controller and leave the stream to it', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    conversationPhase = 'generating' // the controller sent this turn: its reply streams
    await sendText('hello again')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    fireEvent.click(stopButton()!)
    await pressEscape()
    expect(emitConversation.mock.calls).toEqual([[{ type: 'stop-pressed' }], [{ type: 'stop-pressed' }]])
    expect(streamSignal?.aborted).toBe(false)
    expect(trackSpy).toHaveBeenCalledWith('chat', 'stop_generation')
  })

  it('while the reply is only being read (no stream), Stop is there and both it and Esc stop it (QG-1)', async () => {
    conversationActive = true
    conversationPhase = 'speaking'
    await renderScreen()
    await composerReady()
    expect(stopButton()).not.toBeNull()
    fireEvent.click(stopButton()!)
    await pressEscape()
    expect(emitConversation.mock.calls).toEqual([[{ type: 'stop-pressed' }], [{ type: 'stop-pressed' }]])
  })

  it.each(['ducked', 'confirming'] as const)('while the reply is held over the user\'s speech (%s), Stop is there and both it and Esc go to the controller', async (phase) => {
    conversationActive = true
    conversationPhase = phase
    await renderScreen()
    await composerReady()
    expect(stopButton()).not.toBeNull()
    fireEvent.click(stopButton()!)
    await pressEscape()
    expect(emitConversation.mock.calls).toEqual([[{ type: 'stop-pressed' }], [{ type: 'stop-pressed' }]])
  })

  it('the Stop of the overlay goes through the controller too', async () => {
    conversationActive = true
    conversationPhase = 'speaking'
    await renderScreen()
    await composerReady()
    act(() => voiceView.patch({ phase: 'speaking', label: 'speaking' }))
    const overlayStop = screen.getByRole('region', { name: 'Voice conversation' }).querySelector('button[title="Stop the reply"]')
    fireEvent.click(overlayStop!)
    expect(emitConversation.mock.calls).toEqual([[{ type: 'stop-pressed' }]])
  })

  // C-1 (ADR-212): a stream the controller does not own (a typed reply in the mode, or one left after a failure) is stopped
  // the normal way; the controller would throw the Stop away.
  it('a typed reply while the mode listens: Stop stops the stream itself, not through the controller', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    await sendText('typed while listening')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    await act(async () => { fireEvent.click(stopButton()!) })
    await waitFor(() => expect(streamSignal?.aborted).toBe(true))
    expect(emitConversation).not.toHaveBeenCalledWith({ type: 'stop-pressed' })
  })

  it('a typed reply while the mode listens: Esc stops the stream itself too', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    await sendText('typed while listening')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    await pressEscape()
    await waitFor(() => expect(streamSignal?.aborted).toBe(true))
    expect(emitConversation).not.toHaveBeenCalledWith({ type: 'stop-pressed' })
  })

  it('a reply left running after the loop paused: the Stop of the overlay stops it the normal way', async () => {
    conversationActive = true
    conversationPhase = 'idle'
    await renderScreen()
    await composerReady()
    await sendText('left running')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    act(() => voiceView.patch({ phase: 'generating', label: 'thinking' }))
    const overlayStop = screen.getByRole('region', { name: 'Voice conversation' }).querySelector('button[title="Stop the reply"]')
    await act(async () => { fireEvent.click(overlayStop!) })
    await waitFor(() => expect(streamSignal?.aborted).toBe(true))
    expect(emitConversation).not.toHaveBeenCalledWith({ type: 'stop-pressed' })
  })

  // Verify N-1: while the loop only reads its reply (its stream over), a reply typed meanwhile streams too. One Stop cuts
  // the reading through the controller and stops the typed stream the normal way.
  it('while the loop reads its reply and a typed reply streams, one Stop stops both', async () => {
    conversationActive = true
    conversationPhase = 'speaking'
    await renderScreen()
    await composerReady()
    await sendText('typed while it reads')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    await act(async () => { fireEvent.click(stopButton()!) })
    expect(emitConversation).toHaveBeenCalledWith({ type: 'stop-pressed' })
    await waitFor(() => expect(streamSignal?.aborted).toBe(true))
  })

  it('while listening there is no Stop, and Esc does nothing', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    expect(stopButton()).toBeNull()
    await pressEscape()
    expect(emitConversation).not.toHaveBeenCalled()
  })

  it('with the mode off, Stop stops the stream as before', async () => {
    await renderScreen()
    await composerReady()
    await sendText('hello again')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    await act(async () => { fireEvent.click(stopButton()!) })
    await waitFor(() => expect(streamSignal?.aborted).toBe(true))
    expect(emitConversation).not.toHaveBeenCalled()
  })

  it('with the mode off, Esc stops the stream as before', async () => {
    await renderScreen()
    await composerReady()
    await sendText('hello again')
    await waitFor(() => expect(stopButton()).not.toBeNull())
    await pressEscape()
    await waitFor(() => expect(streamSignal?.aborted).toBe(true))
    expect(emitConversation).not.toHaveBeenCalled()
  })
})
