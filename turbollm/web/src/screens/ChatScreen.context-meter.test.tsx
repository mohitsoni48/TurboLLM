// The context meter never reads a voice reply's measurement (OR-13): a voice turn sends the slim voice prompt and two
// tools, so its `ctxUsed` is far smaller than what the next typed turn sends. The meter shows the last typed reply's
// reading, and the compaction projection is judged against that same reply.
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelEntry } from '../lib/types'

vi.setConfig({ testTimeout: 30_000 })

const CTX_MAX = 65_536

vi.mock('../lib/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/queries')>()
  const { useQuery } = await import('@tanstack/react-query')
  return {
    ...actual,
    useStatus: () => ({ data: { engine: { state: 'running' }, model: { key: 'qwen3-8b', name: 'Qwen3 8B', ctx: CTX_MAX } }, isError: false, error: null }),
    useModels: () => useQuery({ queryKey: actual.queryKeys.models, queryFn: async () => ({ models: [LOADED_ROW] }) }),
    useModelActions: () => ({ load: { mutate: vi.fn(), isPending: false }, eject: { mutate: vi.fn(), isPending: false } }),
    useModelDetail: () => ({ data: undefined }),
    useEngines: () => ({ data: undefined }),
    useSettings: () => ({ query: { data: undefined } }),
    useSysInfo: () => ({ data: { os: 'linux/x64' } }),
    useChatAgents: () => ({ data: [] }),
    useBuiltinAgentOverrides: () => ({ data: {} }),
  }
})

const LOADED_ROW: Partial<ModelEntry> = {
  key: 'qwen3-8b', name: 'Qwen3 8B', quant: 'Q8_0', incomplete: false, parseError: null, loaded: true, compatibleWithActiveEngine: true,
}

let conv: Record<string, unknown> = {}

vi.mock('../lib/chat-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-queries')>()
  return {
    ...actual,
    useConversation: () => ({ data: conv }),
    useConversationMutations: () => {
      const idle = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false })
      return {
        create: idle(), update: idle(), compact: idle(), deleteMsg: idle(), editMsg: idle(), regenerate: idle(), stop: idle(), undoCompaction: idle(),
      }
    },
  }
})

vi.mock('../lib/link-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/link-queries')>()),
  useLinks: () => ({ data: [] }),
  useRemoteModels: () => ({ data: [] }),
  useLinkStatus: () => ({ data: undefined }),
}))
vi.mock('../lib/agent-api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/agent-api')>()), fetchSkills: () => Promise.resolve([]) }))
vi.mock('../lib/useIsDesktop', () => ({ useIsDesktop: () => true }))
vi.mock('../lib/pdf-extract', () => ({ extractPdfText: vi.fn() }))
vi.mock('./chat/ConversationSidebar', () => ({ ConversationSidebar: () => null }))
vi.mock('./chat/ConversationSettingsDialog', () => ({ ConversationSettingsDialog: () => null }))
vi.mock('./models/ModelDetailDialog', () => ({ ModelDetailDialog: () => null }))
vi.mock('../components/ModelLoadMenu', () => ({ ModelLoadMenu: () => null }))
vi.mock('../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/api')>()), track: vi.fn() }))

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
  })
})

afterEach(() => { vi.unstubAllGlobals() })

let clock = 0
const at = () => `2026-12-13T00:00:${String(clock++).padStart(2, '0')}Z`

const question = (id: string) => ({ id, role: 'user', content: 'a question', toolCalls: [], createdAt: at() })
const reply = (id: string, ctxUsed: number, voice?: boolean) =>
  ({ id, role: 'assistant', content: 'an answer', toolCalls: [], createdAt: at(), stats: { ctxUsed, ctxMax: CTX_MAX, ...(voice ? { voice } : {}) } })
const typedReply = (id: string, ctxUsed: number) => reply(id, ctxUsed)
const voiceReply = (id: string, ctxUsed: number) => reply(id, ctxUsed, true)

function chatOf(messages: unknown[], extra: Record<string, unknown> = {}) {
  conv = {
    id: 'c1', title: 'A chat', systemPrompt: '', modelKey: 'qwen3-8b', sampling: {}, expertMode: false,
    skillIds: [], allowedTools: [], preserveThinking: true, messages, ...extra,
  }
}

async function meterReading(): Promise<string> {
  const { ChatScreen } = await import('./ChatScreen')
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: () => {} })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/workspace/chat/c1']}>
        <Routes><Route path="/workspace/chat/:convId" element={<ChatScreen />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const meter = await waitFor(() => screen.getByTitle(/^Context: /))
  return meter.getAttribute('title') ?? ''
}

const reads = (ctxUsed: number) => `Context: ${ctxUsed.toLocaleString()} / ${CTX_MAX.toLocaleString()} tokens`

describe('ChatScreen: the context meter after voice turns', () => {
  it('shows the typed reply\'s reading when a voice reply came after it', async () => {
    chatOf([question('u1'), typedReply('a1', 29_000), question('u2'), voiceReply('a2', 1_400)])

    expect(await meterReading()).toBe(reads(29_000))
  })

  it('shows a newer typed reply\'s reading once there is one', async () => {
    chatOf([question('u1'), typedReply('a1', 29_000), question('u2'), voiceReply('a2', 1_400), question('u3'), typedReply('a3', 30_100)])

    expect(await meterReading()).toBe(reads(30_100))
  })

  it('shows the last voice reply\'s reading when every reply was a voice reply', async () => {
    chatOf([question('u1'), voiceReply('a1', 1_200), question('u2'), voiceReply('a2', 1_400)])

    expect(await meterReading()).toBe(reads(1_400))
  })

  it('still projects a compaction made after the typed reading, though a voice reply came after it', async () => {
    const messages = [question('u1'), typedReply('a1', 29_000)]
    const compactionAppliedAt = at()
    messages.push(question('u2'), voiceReply('a2', 1_400))
    chatOf(messages, {
      compactionAppliedAt, compactionTokensBefore: 20_000, compactionSummary: 'x'.repeat(350), compactionUpToMessageId: 'u1',
    })

    expect(await meterReading()).toBe(reads(29_000 - 20_000 + 100))
  })
})
