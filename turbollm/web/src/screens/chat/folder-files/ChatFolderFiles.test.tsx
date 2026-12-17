// What ChatScreen mounts for folder files (GitHub #341): the header chip "<folder> · N files" that toggles the panel,
// and the panel mount that follows the active chat to its folder (or closes when the chat has none).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderFile } from '@contract/folder-files'
import { listFolders } from '../../../lib/chat-api'
import { listFolderFiles } from '../../../lib/folder-files-api'
import { ChatFolderFilesPanel, FolderFilesChip } from './ChatFolderFiles'
import { PANEL_DEFAULT_W, useFolderFilesPanel } from './useFolderFilesPanel'

vi.mock('../../../lib/chat-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/chat-api')>()),
  listFolders: vi.fn(),
}))
vi.mock('../../../lib/folder-files-api', () => ({
  listFolderFiles: vi.fn(),
  uploadFolderFiles: vi.fn(),
  deleteFolderFile: vi.fn(),
  fetchFolderFileContent: vi.fn(),
  fetchFolderDeletePreview: vi.fn(),
}))

const fileIn = (folderId: string, name: string): FolderFile => ({
  id: `${folderId}-${name}`, folderId, name, kind: 'text', ext: 'md', mime: 'text/plain', sizeBytes: 1, createdAt: '',
})

const folder = (id: string, name: string) => ({ id, name, sortOrder: 0, createdAt: '', updatedAt: '' })

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
}

const panel = () => useFolderFilesPanel.getState()

beforeEach(() => {
  vi.mocked(listFolders).mockReset().mockResolvedValue({ folders: [folder('f1', 'Q3 plan'), folder('f2', 'Taxes')] })
  vi.mocked(listFolderFiles).mockReset().mockImplementation(async (folderId: string) => {
    const files = folderId === 'f1' ? [fileIn('f1', 'a.md'), fileIn('f1', 'b.md'), fileIn('f1', 'c.md')] : [fileIn(folderId, 'x.md')]
    return { files, totalBytes: files.length, limits: { maxFiles: 50, maxFolderBytes: 1, maxBytesByKind: { text: 1, image: 1, pdf: 1 }, acceptedExts: ['md'] } }
  })
  useFolderFilesPanel.setState({ open: false, folderId: null, selectedFileId: null, width: PANEL_DEFAULT_W })
})

describe('FolderFilesChip', () => {
  it('names the folder and its file count, and toggles the panel on that folder', async () => {
    render(<FolderFilesChip folderId="f1" />, { wrapper })
    const chip = await screen.findByRole('button', { name: 'Q3 plan · 3 files' })
    fireEvent.click(chip)
    expect(panel()).toMatchObject({ open: true, folderId: 'f1' })
    fireEvent.click(chip)
    expect(panel().open).toBe(false)
  })

  it('says one file in the singular', async () => {
    render(<FolderFilesChip folderId="f2" />, { wrapper })
    expect(await screen.findByRole('button', { name: 'Taxes · 1 file' })).toBeInTheDocument()
  })

  it('disappears once the folders list no longer has its folder (deleted here or in another tab)', async () => {
    render(<FolderFilesChip folderId="gone" />, { wrapper })
    await vi.waitFor(() => expect(listFolders).toHaveBeenCalled())
    await vi.waitFor(() => expect(screen.queryByRole('button')).toBeNull())
  })
})

describe('ChatFolderFilesPanel', () => {
  const mount = (activeFolderId: string | null | undefined, extra: { readOnly?: boolean; allowedTools?: string[] } = {}) => (
    <ChatFolderFilesPanel activeFolderId={activeFolderId} isDesktop {...extra} />
  )

  it('shows the panel with the name of the folder it is open on', async () => {
    useFolderFilesPanel.setState({ open: true, folderId: 'f2' })
    render(mount('f1'), { wrapper })
    expect(await screen.findByRole('heading', { name: 'Taxes · Files' })).toBeInTheDocument()
  })

  it('follows the active chat to its new folder while open', async () => {
    useFolderFilesPanel.setState({ open: true, folderId: 'f1' })
    const { rerender } = render(mount('f1'), { wrapper })
    rerender(mount('f2'))
    expect(panel()).toMatchObject({ open: true, folderId: 'f2' })
  })

  it('closes when the active chat moves to a chat in no folder', () => {
    useFolderFilesPanel.setState({ open: true, folderId: 'f1' })
    const { rerender } = render(mount('f1'), { wrapper })
    rerender(mount(null))
    expect(panel().open).toBe(false)
  })

  it('leaves the panel alone while the active chat is still loading', () => {
    useFolderFilesPanel.setState({ open: true, folderId: 'f1' })
    const { rerender } = render(mount('f1'), { wrapper })
    rerender(mount(undefined))
    expect(panel()).toMatchObject({ open: true, folderId: 'f1' })
  })

  it('keeps a folder the sidebar opened while the active chat stays put', () => {
    render(mount('f1'), { wrapper })
    act(() => panel().openFolder('f2'))
    expect(panel()).toMatchObject({ open: true, folderId: 'f2' })
  })

  it('closes and drops its selection once the folder it is open on no longer exists', async () => {
    useFolderFilesPanel.setState({ open: true, folderId: 'gone', selectedFileId: 'gone-a.md' })
    render(mount(null), { wrapper })
    await vi.waitFor(() => expect(panel()).toMatchObject({ open: false, selectedFileId: null }))
  })

  it('stays open on a folder that still exists', async () => {
    useFolderFilesPanel.setState({ open: true, folderId: 'f2' })
    render(mount('f1'), { wrapper })
    await screen.findByRole('heading', { name: 'Taxes · Files' })
    expect(panel()).toMatchObject({ open: true, folderId: 'f2' })
  })

  it('passes the read-only flag through: no upload control in the share view', async () => {
    useFolderFilesPanel.setState({ open: true, folderId: 'f1' })
    render(mount('f1', { readOnly: true }), { wrapper })
    await screen.findByText('a.md')
    expect(screen.queryByRole('button', { name: /upload/i })).toBeNull()
  })

  it('passes the active chat\'s tools through to the panel hint', async () => {
    useFolderFilesPanel.setState({ open: true, folderId: 'f1' })
    render(mount('f1', { allowedTools: [] }), { wrapper })
    expect(await screen.findByText('The Blank agent uses no tools.')).toBeInTheDocument()
  })
})
