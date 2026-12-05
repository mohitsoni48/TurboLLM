// A read_folder_file tool card offers "Open <name>" (GitHub #341), which opens the Files panel on that file. The card
// trusts only the chat's own folder (`chatFolderId`): none passed means no button, a chat in no folder a disabled one.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderFile } from '@contract/folder-files'
import type { Message } from '../../lib/chat-types'
import { listFolderFiles } from '../../lib/folder-files-api'
import { MessageBubble } from './MessageBubble'
import { PANEL_DEFAULT_W, useFolderFilesPanel } from './folder-files/useFolderFilesPanel'

vi.mock('../../lib/folder-files-api', () => ({
  listFolderFiles: vi.fn(),
  uploadFolderFiles: vi.fn(),
  deleteFolderFile: vi.fn(),
  fetchFolderFileContent: vi.fn(),
  fetchFolderDeletePreview: vi.fn(),
}))

const spec: FolderFile = {
  id: 'file-spec', folderId: 'f1', name: 'spec.md', kind: 'text', ext: 'md', mime: 'text/plain; charset=utf-8',
  sizeBytes: 10, createdAt: '2026-12-01T00:00:00Z',
}

function replyCalling(name: string, args: Record<string, unknown>): Message {
  return {
    id: 'a1', convId: 'c1', seq: 2, role: 'assistant', content: 'Done.', reasoning: '', attachments: [],
    textAttachments: [], stats: {}, createdAt: '', variantGroup: null, isActive: true, edited: false,
    toolCalls: [{ id: 't1', name, args, result: 'spec.md, lines 1-3 of 3, 10 B.' }],
  }
}

function renderReply(message: Message, chatFolderId?: string | null) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MessageBubble
        message={message} isLast editingId={null} onEditSave={() => {}} onEditCancel={() => {}}
        {...(chatFolderId === undefined ? {} : { chatFolderId })}
      />
    </QueryClientProvider>,
  )
}

const panel = () => useFolderFilesPanel.getState()
const readSpec = replyCalling('read_folder_file', { name: 'spec.md' })

beforeEach(() => {
  vi.mocked(listFolderFiles).mockReset().mockResolvedValue({
    files: [spec], totalBytes: 10,
    limits: { maxFiles: 50, maxFolderBytes: 1, maxBytesByKind: { text: 1, image: 1, pdf: 1 }, acceptedExts: ['md'] },
  })
  useFolderFilesPanel.setState({ open: false, folderId: null, selectedFileId: null, width: PANEL_DEFAULT_W })
})

describe('MessageBubble — read_folder_file card', () => {
  it('opens the panel on the named file in the chat\'s folder', async () => {
    renderReply(readSpec, 'f1')
    const open = screen.getByRole('button', { name: 'Open spec.md' })
    await waitFor(() => expect(listFolderFiles).toHaveBeenCalledWith('f1'))
    await waitFor(() => {
      fireEvent.click(open)
      expect(panel()).toMatchObject({ open: true, folderId: 'f1', selectedFileId: 'file-spec' })
    })
  })

  it('opens the folder when the named file is no longer in it', async () => {
    renderReply(replyCalling('read_folder_file', { name: 'gone.md' }), 'f1')
    await waitFor(() => expect(listFolderFiles).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Open gone.md' }))
    expect(panel()).toMatchObject({ open: true, folderId: 'f1', selectedFileId: null })
  })

  it('disables the button in a chat that is in no folder, and clicking it does nothing', () => {
    renderReply(readSpec, null)
    const open = screen.getByRole('button', { name: /Open spec\.md/ })
    expect(open).toBeDisabled()
    expect(open).toHaveAttribute('title', 'File is no longer in a folder')
    expect(open).toHaveAccessibleName('Open spec.md (File is no longer in a folder)')
    fireEvent.click(open)
    expect(panel()).toMatchObject({ open: false, folderId: null, selectedFileId: null })
    expect(listFolderFiles).not.toHaveBeenCalled()
  })

  it('shows no button when the caller passes no folder', () => {
    renderReply(readSpec)
    expect(screen.queryByRole('button', { name: /Open spec\.md/ })).toBeNull()
  })

  it.each([undefined, null, 'f1'])('shows no button on other tools (chatFolderId %s)', (chatFolderId) => {
    renderReply(replyCalling('web_search', { query: 'spec.md', name: 'spec.md' }), chatFolderId)
    expect(screen.queryByRole('button', { name: /^Open / })).toBeNull()
  })
})
