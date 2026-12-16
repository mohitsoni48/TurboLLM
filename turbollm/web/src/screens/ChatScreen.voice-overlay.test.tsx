// The voice overlay on the chat screen (plan P4-10): while a voice conversation is on it covers the messages (never
// the composer) or, collapsed, sits as a pill where the voice bar goes; the voice bar is for dictation only; and the
// streaming bubble shows no spinner of its own. The conversation hook is a stand-in here: the screen is what is tested.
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
/** What GET /skills lists. */
let skillList: unknown[] = []
/** What the screen last told the conversation (it writes the notice, B-4). */
let conversationOptions: { answerNeeded?: boolean } = {}
const disableConversation = vi.fn()
const enableConversation = vi.fn()
const conversationLevel = vi.fn((): AnalyserNode | null => null)
vi.mock('./chat/useConversationMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./chat/useConversationMode')>()
  return {
    ...actual,
    useConversationMode: (options: { answerNeeded?: boolean }) => (conversationOptions = options, {
      active: conversationActive,
      phase: conversationActive ? 'listening' : 'idle',
      enable: enableConversation,
      disable: disableConversation,
      interrupt: vi.fn(),
      emit: vi.fn(),
      handsFree: () => conversationActive,
      level: conversationLevel,
    }),
  }
})
vi.mock('./chat/VoiceBar', () => ({ VoiceBar: () => <div data-testid="voice-bar" /> }))
// The routine card itself is tested where it lives; here it only has to be reachable, not covered.
vi.mock('../components/routines/RoutineConfirmToolCard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../components/routines/RoutineConfirmToolCard')>()),
  RoutineConfirmToolCard: () => <button type="button">Confirm routine</button>,
}))

/** A reply that starts and then runs until it is aborted. */
async function* hangingStream(signal: AbortSignal) {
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
  skillList = []
  disableConversation.mockClear()
  enableConversation.mockClear()
  act(() => useVoiceStore.setState({ conversation: true, overlayCollapsed: false }))
})

afterEach(() => {
  act(() => voiceView.patch(VOICE_VIEW_OFF))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.documentElement.removeAttribute('style')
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
  return { ...actual, fetchSkills: () => Promise.resolve(skillList) }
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

const overlay = () => screen.queryByRole('region', { name: 'Voice conversation' })
const pill = () => screen.queryByTestId('voice-pill')

describe('ChatScreen: the voice overlay', () => {
  it('with the conversation on, covers the messages with the overlay and shows no voice bar', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    expect(overlay()).not.toBeNull()
    expect(pill()).toBeNull()
    expect(screen.queryByTestId('voice-bar')).toBeNull()
    expect(overlay()?.contains(screen.getByText('hi there'))).toBe(false)
    expect(overlay()?.parentElement?.contains(screen.getByText('hi there'))).toBe(true)
    expect(overlay()?.parentElement?.contains(screen.getByRole('textbox'))).toBe(false)
  })

  it('collapsed, shows the pill where the voice bar goes and not the overlay', async () => {
    conversationActive = true
    act(() => useVoiceStore.setState({ overlayCollapsed: true }))
    await renderScreen()
    await composerReady()
    expect(overlay()).toBeNull()
    expect(pill()).not.toBeNull()
    expect(screen.queryByTestId('voice-bar')).toBeNull()
  })

  it('Collapse and Expand move between the two', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    fireEvent.click(screen.getByRole('button', { name: /collapse/i }))
    expect(pill()).not.toBeNull()
    expect(overlay()).toBeNull()
    expect(localStorage.getItem('tllm.voice.overlayCollapsed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /expand/i }))
    expect(overlay()).not.toBeNull()
  })

  it('End conversation turns the mode off', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    fireEvent.click(screen.getByRole('button', { name: /end conversation/i }))
    expect(disableConversation).toHaveBeenCalledTimes(1)
  })

  it('with the conversation off, there is no overlay or pill, and dictation keeps its voice bar', async () => {
    await renderScreen()
    await composerReady()
    expect(overlay()).toBeNull()
    expect(pill()).toBeNull()
    expect(screen.getByTestId('voice-bar')).toBeInTheDocument()
  })

  it('a reply streaming in a voice conversation shows no Thinking spinner', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    await sendText('hello again')
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(screen.queryByText('Thinking…')).toBeNull()
  })

  it('a reply streaming outside it still shows the spinner', async () => {
    await renderScreen()
    await composerReady()
    await sendText('hello again')
    await waitFor(() => expect(screen.getByText('Thinking…')).toBeInTheDocument())
  })
})

/** The reply before this turn asked the user to confirm a routine it created. */
function lastReplyWaitsForConfirm() {
  conv = {
    ...BASE_CONV,
    messages: [
      (BASE_CONV.messages as unknown[])[0],
      { id: 'm2', role: 'assistant', content: 'Here it is.', createdAt: '2026-11-15T00:00:01Z', stats: { ctxUsed: 10, ctxMax: 8192 },
        toolCalls: [{ id: 'tc1', name: 'create_routine', args: {}, result: 'Created routine "r1"' }] },
    ],
  }
}

describe('ChatScreen: the overlay never hides a card waiting for the user (QG-5)', () => {
  it('steps aside to the pill by itself, without saving that as the choice, and says why', async () => {
    conversationActive = true
    lastReplyWaitsForConfirm()
    await renderScreen()
    await composerReady()
    expect(overlay()).toBeNull()
    expect(conversationOptions.answerNeeded).toBe(true)
    expect(useVoiceStore.getState().overlayCollapsed).toBe(false)
    expect(localStorage.getItem('tllm.voice.overlayCollapsed')).toBeNull()
    expect(screen.getByRole('button', { name: 'Confirm routine' })).toBeInTheDocument()
  })

  it('can still be expanded by hand', async () => {
    conversationActive = true
    lastReplyWaitsForConfirm()
    await renderScreen()
    await composerReady()
    fireEvent.click(screen.getByRole('button', { name: /expand/i }))
    expect(overlay()).not.toBeNull()
  })

  it('lets the saved choice apply again once the next reply starts', async () => {
    conversationActive = true
    lastReplyWaitsForConfirm()
    await renderScreen()
    await composerReady()
    expect(overlay()).toBeNull()
    await sendText('thanks')
    await waitFor(() => expect(overlay()).not.toBeNull())
    expect(pill()).toBeNull()
  })

  it('keeps a saved collapse once the next reply starts', async () => {
    conversationActive = true
    lastReplyWaitsForConfirm()
    act(() => useVoiceStore.setState({ overlayCollapsed: true }))
    await renderScreen()
    await composerReady()
    await sendText('thanks')
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(overlay()).toBeNull()
    expect(conversationOptions.answerNeeded).toBe(false)
  })
})

describe('ChatScreen: the orb hears the microphone of the conversation', () => {
  it('reads the microphone level of the conversation for the orb', async () => {
    conversationActive = true
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => { frames.push(cb); return frames.length }))
    const anything = (): unknown => new Proxy(() => anything(), { get: () => anything(), set: () => true })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => anything() as CanvasRenderingContext2D)
    for (const name of ['--info', '--accent', '--faint']) document.documentElement.style.setProperty(name, '#808080')
    await renderScreen()
    await composerReady()
    act(() => voiceView.patch({ phase: 'listening', label: 'listening' }))
    act(() => { for (const frame of frames.splice(0)) frame(16) })
    expect(conversationLevel).toHaveBeenCalled()
  })
})

/** Exactly one status region, and the very same node (toEqual would compare DOM nodes by shape). */
function expectOneStatusRegion(region: HTMLElement) {
  const regions = screen.getAllByRole('status')
  expect(regions).toHaveLength(1)
  expect(regions[0]).toBe(region)
}

// Review P4 B-6: one status region for the conversation, kept across collapse, expand and the step-aside, so a switch
// of surface is never announced again.
describe('ChatScreen: one status region for the voice conversation', () => {
  it('is the same node across collapse and expand', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    const region = screen.getByRole('status')
    fireEvent.click(screen.getByRole('button', { name: /collapse/i }))
    expectOneStatusRegion(region)
    fireEvent.click(screen.getByRole('button', { name: /expand/i }))
    expectOneStatusRegion(region)
  })

  it('is the same node when the overlay steps aside for a reply waiting on the user', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    const region = screen.getByRole('status')
    expect(overlay()).not.toBeNull()
    lastReplyWaitsForConfirm()
    await sendText('make it a routine')
    await waitFor(() => expectOneStatusRegion(region))
  })

  it('is not there while the conversation is off', async () => {
    await renderScreen()
    await composerReady()
    expect(screen.queryByRole('status')).toBeNull()
  })
})

// Review P4 B-7: a keyboard user whose surface goes away lands on the other surface's matching control, not on <body>.
describe('ChatScreen: focus follows the voice surface', () => {
  it('Collapse puts focus on Expand, and Expand puts it back on Collapse', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    const collapse = screen.getByRole('button', { name: /collapse/i })
    collapse.focus()
    fireEvent.click(collapse)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /expand/i }))
    fireEvent.click(screen.getByRole('button', { name: /expand/i }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /collapse/i }))
  })

  it('when the overlay steps aside by itself, focus on its Stop moves to the pill\'s Expand', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    act(() => voiceView.patch({ phase: 'speaking', label: 'speaking' }))
    const stop = overlay()!.querySelector<HTMLButtonElement>('button[title="Stop the reply"]')!
    stop.focus()
    expect(document.activeElement).toBe(stop)
    lastReplyWaitsForConfirm()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x' } }) // any render reads the chat again
    await waitFor(() => expect(pill()).not.toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /expand/i }))
  })

  it('leaves focus alone when it was not on the surface that went away', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    const box = screen.getByRole('textbox')
    box.focus()
    act(() => useVoiceStore.setState({ overlayCollapsed: true }))
    expect(document.activeElement).toBe(box)
  })
})

// Review P4 B-3 (E-28): the composer stays usable with the overlay up; nothing of the hidden scroller shows through it.
describe('ChatScreen: what sits above the voice overlay', () => {
  /** The message scroller says it is scrolled up from the end, as a user reading back would leave it. */
  function scrollUp() {
    const scroller = document.querySelector<HTMLElement>('.overflow-y-auto')!
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    scroller.scrollTop = 0
    fireEvent.scroll(scroller)
  }

  it('the / picker is stacked above the overlay', async () => {
    conversationActive = true
    skillList = [{ id: 'notes', name: 'Notes', description: 'Take notes', instructions: '', tools: [] }]
    await renderScreen()
    await composerReady()
    expect(overlay()).not.toBeNull()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/' } })
    const picker = (await screen.findByText('/notes')).closest('.absolute')!
    expect(picker.className).toMatch(/\bz-30\b/)
  })

  it('no Jump to latest while the overlay covers the messages', async () => {
    conversationActive = true
    await renderScreen()
    await composerReady()
    await sendText('hello again')
    await waitFor(() => expect(sent).toHaveLength(1))
    act(() => scrollUp())
    expect(screen.queryByText('Jump to latest')).toBeNull()
  })

  it('Jump to latest is there with the pill, as without the conversation', async () => {
    conversationActive = true
    act(() => useVoiceStore.setState({ overlayCollapsed: true }))
    await renderScreen()
    await composerReady()
    await sendText('hello again')
    await waitFor(() => expect(sent).toHaveLength(1))
    act(() => scrollUp())
    expect(screen.getByText('Jump to latest')).toBeInTheDocument()
  })
})
