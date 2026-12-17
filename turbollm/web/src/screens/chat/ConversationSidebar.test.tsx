import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationSidebar } from './ConversationSidebar'
import { PANEL_DEFAULT_W, useFolderFilesPanel } from './folder-files/useFolderFilesPanel'
import { fetchFolderDeletePreview } from '../../lib/folder-files-api'
import type { Conversation, Folder } from '../../lib/chat-types'
import type { CodeSession } from '../../lib/code-types'
import type { ModelEntry, Status } from '../../lib/types'

const RUNNING_SESSION: CodeSession = {
  id: 's-running',
  convId: 'c-running',
  title: 'Refactor the build pipeline',
  status: 'review',
  branch: 'main',
  when: '2m ago',
  add: 12,
  del: 3,
  createdAt: new Date().toISOString(),
  repoRoot: '/repo/turbollm',
  codeAgent: 'turbollm',
  running: true,
}

const IDLE_SESSION: CodeSession = {
  id: 's-idle',
  convId: 'c-idle',
  title: 'Fix the flaky test',
  status: 'review',
  branch: 'main',
  when: '1h ago',
  add: 4,
  del: 1,
  createdAt: new Date().toISOString(),
  repoRoot: '/repo/turbollm',
  codeAgent: 'turbollm',
  running: false,
}

// listCodeSessions is what useCodeSessions (ConversationSidebar's own CodeSessionsList) polls —
// mocking here is the ADR-256 scenario itself: a session running in the DAEMON background, with
// no locally-open SSE connection driving any client-side "generating" state for it.
vi.mock('../../lib/code-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/code-api')>()
  return {
    ...actual,
    listCodeSessions: vi.fn(async () => ({ sessions: [RUNNING_SESSION, IDLE_SESSION] })),
  }
})

const catalog: { status: Status | undefined; models: ModelEntry[] | undefined } = { status: undefined, models: undefined }

vi.mock('../../lib/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/queries')>()),
  useStatus: () => ({ data: catalog.status }),
  useModels: () => ({ data: catalog.models ? { models: catalog.models, scanning: false } : undefined }),
}))

// The chat list's data for the folder tests below; empty for every other test.
const chatData: { folders: Folder[]; conversations: Conversation[] } = { folders: [], conversations: [] }

vi.mock('../../lib/chat-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/chat-api')>()),
  listFolders: vi.fn(async () => ({ folders: chatData.folders })),
  listConversations: vi.fn(async () => ({ conversations: chatData.conversations, nextCursor: 'more' })),
}))

vi.mock('../../lib/folder-files-api', () => ({
  listFolderFiles: vi.fn(),
  uploadFolderFiles: vi.fn(),
  deleteFolderFile: vi.fn(),
  fetchFolderFileContent: vi.fn(),
  fetchFolderDeletePreview: vi.fn(),
}))

function renderSidebar(collapsed = false, route = '/workspace/code') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[route]}>
        <ConversationSidebar activeId={null} onSelect={() => {}} onNew={() => {}} collapsed={collapsed} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  catalog.status = undefined
  catalog.models = undefined
  chatData.folders = []
  chatData.conversations = []
})

// GitHub #341: a folder's menu opens its Files panel, and the delete dialog states what goes, counted by the server.
describe('ConversationSidebar — folder files', () => {
  const PLAN: Folder = { id: 'f1', name: 'Q3 plan', sortOrder: 0, createdAt: '', updatedAt: '' }
  const chatIn = (id: string, folderId: string): Conversation => ({
    id, title: `Chat ${id}`, systemPrompt: '', modelKey: 'm1', sampling: {}, expertMode: false, preserveThinking: true,
    updatedAt: new Date().toISOString(), createdAt: new Date().toISOString(), folderId,
  } as Conversation)

  beforeEach(() => {
    chatData.folders = [PLAN]
    // The sidebar's first page holds only 50 of the folder's chats; the server counts all of them.
    chatData.conversations = Array.from({ length: 50 }, (_, i) => chatIn(`c${i}`, PLAN.id))
    useFolderFilesPanel.setState({ open: false, folderId: null, selectedFileId: null, width: PANEL_DEFAULT_W })
    vi.mocked(fetchFolderDeletePreview).mockReset()
  })

  async function openFolderMenu(user: ReturnType<typeof userEvent.setup>) {
    renderSidebar(false, '/workspace/chat')
    await screen.findByText('Q3 plan')
    await user.click(screen.getByTitle('Folder actions'))
  }

  async function openDeleteDialog() {
    const user = userEvent.setup()
    await openFolderMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: /Delete folder/ }))
    return screen.findByRole('alertdialog')
  }

  it('opens the Files panel on that folder from its menu', async () => {
    const user = userEvent.setup()
    await openFolderMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: /Files/ }))
    expect(useFolderFilesPanel.getState()).toMatchObject({ open: true, folderId: 'f1' })
  })

  it('states the server\'s chat and file counts, not the loaded page\'s', async () => {
    vi.mocked(fetchFolderDeletePreview).mockResolvedValue({ chats: 120, files: 2 })
    const dialog = await openDeleteDialog()
    await waitFor(() => expect(dialog).toHaveTextContent(
      'Delete folder Q3 plan? Its 120 chats are kept and moved out. Its 2 files are deleted.',
    ))
    expect(fetchFolderDeletePreview).toHaveBeenCalledWith('f1')
  })

  it('leaves the files clause out when the folder has no files', async () => {
    vi.mocked(fetchFolderDeletePreview).mockResolvedValue({ chats: 3, files: 0 })
    const dialog = await openDeleteDialog()
    await waitFor(() => expect(dialog).toHaveTextContent('Delete folder Q3 plan? Its 3 chats are kept and moved out.'))
    expect(dialog).not.toHaveTextContent(/files? (is|are) deleted/)
  })

  it('says it in the singular, and when there are no chats', async () => {
    vi.mocked(fetchFolderDeletePreview).mockResolvedValue({ chats: 0, files: 1 })
    const dialog = await openDeleteDialog()
    await waitFor(() => expect(dialog).toHaveTextContent('Delete folder Q3 plan? It has no chats. Its 1 file is deleted.'))
  })

  it('shows the number-free sentence while the counts load', async () => {
    vi.mocked(fetchFolderDeletePreview).mockReturnValue(new Promise(() => {}))
    const dialog = await openDeleteDialog()
    expect(dialog).toHaveTextContent('Delete folder Q3 plan? Its chats are kept and moved out.')
    expect(dialog).not.toHaveTextContent(/\d+ (chat|file)/)
  })

  it('shows the number-free sentence when the counts cannot be read', async () => {
    vi.mocked(fetchFolderDeletePreview).mockRejectedValue(new Error('offline'))
    const dialog = await openDeleteDialog()
    await waitFor(() => expect(fetchFolderDeletePreview).toHaveBeenCalled())
    expect(dialog).toHaveTextContent('Delete folder Q3 plan? Its chats are kept and moved out.')
  })
})

// ADR-444, amended 2026-09-25: the playground is a Workspace tab beside Chat, Code and Routines, not a link under them.
describe('ConversationSidebar — the text classification tab', () => {
  const LAYA_LOADED = {
    textClassification: { key: 'laya-key', name: 'laya', runtime: 'laya', state: 'running', slot: 'pool', checkpoints: ['english'] },
    jev: null,
    laya: null,
  } as unknown as Status
  const LIBRARY_LAYA = { key: 'laya-key', name: 'laya', loaded: true, laya: { checkpoints: ['english'] } } as unknown as ModelEntry

  it('offers the playground inside the Workspace mode control, with no link under it', () => {
    catalog.status = LAYA_LOADED
    catalog.models = [LIBRARY_LAYA]
    renderSidebar()
    const group = screen.getByRole('group', { name: 'Workspace mode' })
    expect(within(group).getByRole('link', { name: /Text classification/ })).toHaveAttribute('href', '/workspace/text-classification')
    expect(screen.queryByText(/Open playground/)).toBeNull()
  })

  it('offers it as an icon in the collapsed rail', () => {
    catalog.status = LAYA_LOADED
    catalog.models = [LIBRARY_LAYA]
    renderSidebar(true)
    expect(screen.getByTitle('Text classification')).toHaveAttribute('href', '/workspace/text-classification')
    expect(screen.queryByTitle('Open the text classification playground')).toBeNull()
  })
})

describe('ConversationSidebar — background-running Code sessions (ADR-256)', () => {
  it('shows a live indicator for a session the daemon reports running, even with no tab open on it', async () => {
    renderSidebar()
    // Both sessions share the same underlying "Needs review" DB status (toSessionStatus
    // collapses running/queued to 'review') — only the live `running` flag tells them apart.
    // The running one gets a distinct "Running" label; the idle one keeps the plain status label.
    expect(await screen.findByText(/Running/)).toBeInTheDocument()
    expect(screen.getByText(/Needs review/)).toBeInTheDocument()
  })

  it('keeps the plain status label on a session that is not live, even though it shares the running one\'s DB status', async () => {
    renderSidebar()
    const idleTitle = await screen.findByText('Fix the flaky test')
    const idleRow = idleTitle.closest('[role="button"]')
    expect(idleRow).not.toBeNull()
    expect(idleRow).toHaveTextContent('Needs review')
    expect(idleRow).not.toHaveTextContent('Running')
  })
})
