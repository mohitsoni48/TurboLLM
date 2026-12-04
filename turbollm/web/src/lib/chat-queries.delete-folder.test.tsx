// Deleting a folder (GitHub #341, QA F1) unassigns its chats on the server, so an open chat's own cached copy must be
// refreshed too: its folderId drives the header chip and the Files panel, which otherwise kept showing the gone folder.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteFolder, getConversation } from './chat-api'
import type { Conversation } from './chat-types'
import { useConversation, useConversationMutations } from './chat-queries'

vi.mock('./chat-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./chat-api')>()),
  deleteFolder: vi.fn(),
  getConversation: vi.fn(),
  listConversations: vi.fn().mockResolvedValue({ conversations: [] }),
  listFolders: vi.fn().mockResolvedValue({ folders: [] }),
}))

const chatIn = (folderId: string | null) => ({ id: 'c1', title: 'Plan', folderId, messages: [] }) as unknown as Conversation

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
}

beforeEach(() => {
  vi.mocked(deleteFolder).mockReset().mockResolvedValue({ ok: true })
  vi.mocked(getConversation).mockReset()
    .mockResolvedValueOnce(chatIn('f1'))
    .mockResolvedValue(chatIn(null))
})

describe('deleteFolder', () => {
  it('refreshes an open chat so it no longer names the deleted folder', async () => {
    const { result } = renderHook(() => ({ chat: useConversation('c1'), mut: useConversationMutations() }), { wrapper })
    await waitFor(() => expect(result.current.chat.data?.folderId).toBe('f1'))

    await act(() => result.current.mut.deleteFolder.mutateAsync('f1'))

    await waitFor(() => expect(result.current.chat.data?.folderId).toBeNull())
  })
})
