// Characterisation before refactor R3 (plan section 2): the conversation sidebar keeps its own copy of the
// path-to-mode rule today (ConversationSidebar.tsx, `mode`), which decides its new action and whether the Chat-only
// Import action shows. R3 replaces that copy with the shared `workspaceModeOf`; these cases must stay green. Rendered
// collapsed, where each action is a titled icon, with the lists the sidebar reads stubbed as in
// ConversationSidebar.test.tsx.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { ConversationSidebar } from './ConversationSidebar'

vi.mock('../../lib/code-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/code-api')>()),
  listCodeSessions: vi.fn(async () => ({ sessions: [] })),
}))
vi.mock('../../lib/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/queries')>()),
  useStatus: () => ({ data: undefined }),
  useModels: () => ({ data: undefined }),
}))
vi.mock('../../lib/chat-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/chat-api')>()),
  listFolders: vi.fn(async () => ({ folders: [] })),
  listConversations: vi.fn(async () => ({ conversations: [], nextCursor: null })),
}))
vi.mock('../../lib/folder-files-api', () => ({
  listFolderFiles: vi.fn(),
  uploadFolderFiles: vi.fn(),
  deleteFolderFile: vi.fn(),
  fetchFolderFileContent: vi.fn(),
  fetchFolderDeletePreview: vi.fn(),
}))

const IMPORT = 'Import chat (.turbollm-chat.json or OpenAI JSON)'

function renderAt(route: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[route]}>
        <ConversationSidebar activeId={null} onSelect={() => {}} onNew={() => {}} onImport={() => {}} collapsed />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('R3 characterisation: the sidebar mode each path maps to', () => {
  it.each([
    ['/workspace', 'New chat (Ctrl+N)', true],
    ['/workspace/chat', 'New chat (Ctrl+N)', true],
    ['/workspace/chat/abc', 'New chat (Ctrl+N)', true],
    ['/workspace/code', 'New session', false],
    ['/workspace/code/s1', 'New session', false],
    ['/workspace/routines', 'New routine', false],
  ])('%s offers %s, Import shown: %s', (route, newLabel, importShown) => {
    renderAt(route)
    expect(screen.getByTitle(newLabel)).toBeInTheDocument()
    expect(screen.queryByTitle(IMPORT) !== null).toBe(importShown)
  })
})
