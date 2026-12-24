// An empty chat on a machine with no models said "Select a model above to begin" with nothing above to select. It now
// leads to Discover, where a model is downloaded (ADR-338: no first-run screen ends without a next action). Renders the
// REAL screen with the data hooks and heavy children stubbed at their boundary, as ChatScreen.remote-token.test.tsx does.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../lib/api'
import type { ModelEntry, ModelsList } from '../lib/types'

vi.setConfig({ testTimeout: 30_000 })

const SELECT_TEXT = 'Select a model above to begin'
const HOST_TEXT = 'Load a model on the host to begin'
const library = (models: Array<Partial<ModelEntry>>, scanning = false) =>
  ({ models, scanning, lastScanAt: '' }) as unknown as ModelsList
const ownerStatus = { data: { engine: { state: 'stopped' }, model: null, downloads: { active: 0 } },isError: false, error: null }
const scopedTokenStatus = {
  data: undefined,
  isError: true,
  error: new ApiError('forbidden', 'This access token is not allowed to do that.', 403),
}

let modelsList: ModelsList | undefined
let settings: { experimental: { turboLink: boolean } } | undefined
let links: unknown[] | undefined
let remoteModels: { data: unknown[] | undefined; isError: boolean }
let statusResult: { data: unknown; isError: boolean; error: unknown } = ownerStatus
const trackSpy = vi.hoisted(() => vi.fn())

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
  })
  modelsList = library([])
  settings = { experimental: { turboLink: true } }
  links = []
  remoteModels = { data: undefined, isError: false }
  statusResult = ownerStatus
  trackSpy.mockClear()
})

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  track: trackSpy,
}))

vi.mock('../lib/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/queries')>()),
  useStatus: () => statusResult,
  useModels: () => ({ data: modelsList }),
  useModelActions: () => ({
    load: { mutate: vi.fn(), isPending: false },
    eject: { mutate: vi.fn(), isPending: false },
  }),
  useModelDetail: () => ({ data: undefined }),
  useEngines: () => ({ data: undefined }),
  useSettings: () => ({ query: { data: settings } }),
  useSysInfo: () => ({ data: undefined }),
  useChatAgents: () => ({ data: [] }),
  useBuiltinAgentOverrides: () => ({ data: {} }),
}))

vi.mock('../lib/chat-queries', async (importOriginal) => {
  const idle = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false })
  return {
    ...(await importOriginal<typeof import('../lib/chat-queries')>()),
    useConversation: () => ({ data: undefined }),
    useConversationMutations: () => ({
      create: idle(), update: idle(), compact: idle(), deleteMsg: idle(),
      editMsg: idle(), regenerate: idle(), stop: idle(), undoCompaction: idle(),
    }),
  }
})

vi.mock('../lib/link-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/link-queries')>()),
  useLinks: () => ({ data: links }),
  useRemoteModels: () => remoteModels,
  useLinkStatus: () => ({ data: undefined }),
}))

vi.mock('../lib/agent-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/agent-api')>()),
  fetchSkills: () => Promise.resolve([]),
}))

vi.mock('../lib/useIsDesktop', () => ({ useIsDesktop: () => true }))
vi.mock('../lib/pdf-extract', () => ({ extractPdfText: vi.fn() }))
vi.mock('./chat/ConversationSidebar', () => ({ ConversationSidebar: () => null }))
vi.mock('./chat/ConversationSettingsDialog', () => ({ ConversationSettingsDialog: () => null }))
vi.mock('./models/ModelDetailDialog', () => ({ ModelDetailDialog: () => null }))
vi.mock('../components/ModelLoadMenu', () => ({ ModelLoadMenu: () => null }))

function CurrentUrl() {
  const { pathname, search } = useLocation()
  return <p>{`at ${pathname}${search}`}</p>
}

async function renderScreen() {
  const { ChatScreen } = await import('./ChatScreen')
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: () => {} })
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/workspace/chat']}>
        <Routes>
          <Route path="/workspace/chat" element={<ChatScreen />} />
          <Route path="*" element={<CurrentUrl />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const downloadButton = () => screen.queryByRole('button', { name: 'Download a model' })

describe('ChatScreen empty state', () => {
  it('leads to Discover when the machine has no models', async () => {
    await renderScreen()
    expect(screen.queryByText(SELECT_TEXT)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Download a model' }))
    await waitFor(() => expect(screen.getByText('at /models?tab=discover')).toBeInTheDocument())
    expect(trackSpy).toHaveBeenCalledWith('chat', 'open_discover_handoff')
  })

  it('still asks to select a model when there is one', async () => {
    modelsList = library([{ key: 'qwen3-8b', name: 'Qwen3 8B', loaded: false, parseError: null, incomplete: false }])
    await renderScreen()
    expect(screen.getByText(SELECT_TEXT)).toBeInTheDocument()
    expect(downloadButton()).toBeNull()
  })

  it.each([
    ['the list has not arrived', undefined],
    ['the first scan is still running', library([], true)],
  ])('does not claim there are no models while %s', async (_when, list) => {
    modelsList = list
    await renderScreen()
    expect(screen.getByText(SELECT_TEXT)).toBeInTheDocument()
    expect(downloadButton()).toBeNull()
  })

  const LINK = { id: 'l1', name: 'box' }
  const REMOTE = { id: 'box/qwen3-8b', linkId: 'l1', name: 'Qwen3 8B' }
  it.each<[string, () => void]>([
    ['a linked machine has a model', () => { links = [LINK]; remoteModels = { data: [REMOTE], isError: false } }],
    ['the linked machines have not answered', () => { links = [LINK]; remoteModels = { data: undefined, isError: false } }],
    ['nobody knows yet whether there are links', () => { links = undefined; remoteModels = { data: undefined, isError: false } }],
    ['asking the linked machines failed', () => { links = [LINK]; remoteModels = { data: undefined, isError: true } }],
    ['the settings, which say whether links are on, have not arrived', () => { settings = undefined }],
    ['the status, which tells a scoped token, has not arrived', () => { statusResult = { data: undefined, isError: false, error: null } }],
  ])('keeps the old text while %s', async (_when, arrange) => {
    arrange()
    await renderScreen()
    expect(screen.getByText(SELECT_TEXT)).toBeInTheDocument()
    expect(downloadButton()).toBeNull()
  })

  it('offers the download when the linked machines have no model either', async () => {
    links = [LINK]
    remoteModels = { data: [], isError: false }
    await renderScreen()
    expect(downloadButton()).toBeInTheDocument()
  })

  it('offers the download with Turbo Link off, when its lists are never asked for', async () => {
    settings = { experimental: { turboLink: false } }
    links = undefined
    remoteModels = { data: undefined, isError: false }
    await renderScreen()
    expect(downloadButton()).toBeInTheDocument()
  })

  it('says a model is still downloading, and leads to the download', async () => {
    statusResult = { ...ownerStatus, data: { ...ownerStatus.data, downloads: { active: 1 } } }
    await renderScreen()
    expect(screen.getByText('Your model is still downloading.')).toBeInTheDocument()
    expect(downloadButton()).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Open Models' }))
    await waitFor(() => expect(screen.getByText('at /models?tab=discover')).toBeInTheDocument())
    expect(trackSpy).toHaveBeenCalledWith('chat', 'show_downloads_from_library')
  })

  it('leaves a scoped token its own text, since it cannot download on the host', async () => {
    statusResult = scopedTokenStatus
    await renderScreen()
    expect(screen.getByText(HOST_TEXT)).toBeInTheDocument()
    expect(downloadButton()).toBeNull()
  })
})
