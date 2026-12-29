// The folder Files panel (GitHub #341): the file list with upload, drop, delete and the folder total against its cap,
// the selected file's preview, the agent hints, the mobile overlay, and the read-only share view (ADR-070).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderFile, FolderFilesList } from '@contract/folder-files'
import { toast } from '../../../components/ui/sonner'
import {
  deleteFolderFile, fetchFolderFileContent, listFolderFiles, uploadFolderFiles,
} from '../../../lib/folder-files-api'
import { FolderFilesPanel } from './FolderFilesPanel'
import { PANEL_DEFAULT_W, useFolderFilesPanel } from './useFolderFilesPanel'

vi.mock('../../../lib/folder-files-api', () => ({
  listFolderFiles: vi.fn(),
  uploadFolderFiles: vi.fn(),
  deleteFolderFile: vi.fn(),
  fetchFolderFileContent: vi.fn(),
  fetchFolderDeletePreview: vi.fn(),
}))
vi.mock('../../../components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const MB = 1024 * 1024

function fileOf(name: string, sizeBytes: number, kind: FolderFile['kind'] = 'text'): FolderFile {
  const ext = name.slice(name.lastIndexOf('.') + 1)
  return { id: `id-${name}`, folderId: 'f1', name, kind, ext, mime: 'text/plain', sizeBytes, createdAt: '2026-12-01T00:00:00Z' }
}

const twoFiles: FolderFilesList = {
  files: [fileOf('brief.md', 12 * 1024), fileOf('site.png', 1.2 * MB, 'image')],
  totalBytes: 12 * 1024 + 1.2 * MB,
  limits: {
    maxFiles: 50,
    maxFolderBytes: 200 * MB,
    maxBytesByKind: { text: 10 * MB, image: 20 * MB, pdf: 10 * MB },
    acceptedExts: ['md', 'png', 'rst'],
  },
}

function renderPanel(props: Partial<Parameters<typeof FolderFilesPanel>[0]> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  return render(<FolderFilesPanel folderName="Q3 plan" isDesktop {...props} />, { wrapper })
}

const panel = () => useFolderFilesPanel.getState()

beforeEach(() => {
  vi.mocked(listFolderFiles).mockReset().mockResolvedValue(twoFiles)
  vi.mocked(uploadFolderFiles).mockReset()
  vi.mocked(deleteFolderFile).mockReset().mockResolvedValue({ ok: true })
  vi.mocked(fetchFolderFileContent).mockReset().mockResolvedValue(new Blob(['# Brief']))
  vi.mocked(toast.error).mockReset()
  useFolderFilesPanel.setState({ open: true, folderId: 'f1', selectedFileId: null, width: PANEL_DEFAULT_W })
})

describe('FolderFilesPanel list', () => {
  it('lists names, sizes and the folder total against its caps', async () => {
    renderPanel()
    expect(await screen.findByText('brief.md')).toBeInTheDocument()
    expect(screen.getByText('site.png')).toBeInTheDocument()
    expect(screen.getByText('12 KB')).toBeInTheDocument()
    expect(screen.getByText('1.2 MB')).toBeInTheDocument()
    expect(screen.getByText('2 of 50 files · 1.2 of 200 MB')).toBeInTheDocument()
  })

  it('selects a clicked file and shows its preview', async () => {
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: /^brief\.md/ }))
    expect(panel().selectedFileId).toBe('id-brief.md')
    expect(await screen.findByRole('heading', { name: 'Brief' })).toBeInTheDocument()
  })
})

describe('FolderFilesPanel long list', () => {
  // jsdom does no layout, so this checks what the scroll depends on: the box that caps the list's
  // height must be a flex column, or the list inside it grows to its full height and is cut off.
  it('passes its height cap on to the scrolling list', async () => {
    renderPanel()
    await screen.findByText('brief.md')
    const list = screen.getByRole('list')
    const column = list.parentElement as HTMLElement
    const cap = column.parentElement as HTMLElement

    expect(list).toHaveClass('min-h-0', 'overflow-y-auto')
    expect(column).toHaveClass('flex', 'flex-col', 'min-h-0')
    expect(cap).toHaveClass('max-h-[45%]', 'flex', 'flex-col')
  })
})

describe('FolderFilesPanel upload', () => {
  it('uploads the picked files, toasts each refusal and selects the first stored file', async () => {
    vi.mocked(uploadFolderFiles).mockResolvedValue({
      stored: [fileOf('new.md', 10)],
      refused: [{ name: 'logo.svg', reason: 'type_not_allowed', message: '"logo.svg": SVG files are not allowed.' }],
    })
    const { container } = renderPanel()
    await screen.findByText('brief.md')
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.multiple).toBe(true)
    expect(input.accept).toContain('.md')
    const picked = [new File(['x'], 'new.md'), new File(['<svg/>'], 'logo.svg')]
    fireEvent.change(input, { target: { files: picked } })
    await waitFor(() => expect(uploadFolderFiles).toHaveBeenCalledWith('f1', picked))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('"logo.svg": SVG files are not allowed.'))
    expect(panel().selectedFileId).toBe('id-new.md')
  })

  it('narrows the picker to the extensions the folder list says it accepts', async () => {
    const { container } = renderPanel()
    await screen.findByText('brief.md')
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    expect(input.accept).toBe('.md,.png,.rst')
  })

  it.each([
    ['name_conflict', '"brief.md" is already in this folder.'],
    ['write_failed', '"brief.md" could not be saved: the data folder could not be written (ENOSPC).'],
  ] as const)('toasts the daemon\'s own words for a %s refusal', async (reason, message) => {
    vi.mocked(uploadFolderFiles).mockResolvedValue({ stored: [], refused: [{ name: 'brief.md', reason, message }] })
    const { container } = renderPanel()
    await screen.findByText('brief.md')
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'brief.md')] } })
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message))
  })

  it('has a drop zone on desktop that uploads dropped files', async () => {
    vi.mocked(uploadFolderFiles).mockResolvedValue({ stored: [], refused: [] })
    renderPanel()
    const zone = await screen.findByText(/drop files here/i)
    const dropped = [new File(['x'], 'a.md')]
    fireEvent.drop(zone, { dataTransfer: { files: dropped } })
    await waitFor(() => expect(uploadFolderFiles).toHaveBeenCalledWith('f1', dropped))
  })

  it('has no drop zone on mobile', async () => {
    renderPanel({ isDesktop: false })
    await screen.findByText('brief.md')
    expect(screen.queryByText(/drop files here/i)).toBeNull()
    expect(screen.getByRole('button', { name: /upload/i })).toBeInTheDocument()
  })
})

describe('FolderFilesPanel delete', () => {
  it('asks before deleting, then deletes and clears the selection', async () => {
    useFolderFilesPanel.setState({ selectedFileId: 'id-brief.md' })
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete brief.md' }))
    expect(deleteFolderFile).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deleteFolderFile).toHaveBeenCalledWith('f1', 'id-brief.md'))
    await waitFor(() => expect(panel().selectedFileId).toBeNull())
  })
})

describe('FolderFilesPanel hints', () => {
  const agentHint = "This agent can't read folder files. Add Read folder file to it in Customize → Agents."
  const blankHint = 'The Blank agent uses no tools.'

  it.each([
    ['no allow-list', undefined, null],
    ['an allow-list naming read_folder_file', ['web_search', 'read_folder_file'], null],
    ['an allow-list without read_folder_file', ['web_search'], agentHint],
    ['the Blank agent', [], blankHint],
  ])('with %s shows only its own hint', async (_case, allowedTools, expected) => {
    renderPanel({ allowedTools })
    await screen.findByText('brief.md')
    for (const hint of [agentHint, blankHint]) {
      if (hint === expected) expect(screen.getByText(hint)).toBeInTheDocument()
      else expect(screen.queryByText(hint)).toBeNull()
    }
  })
})

describe('FolderFilesPanel on mobile', () => {
  it('is an overlay whose Back button closes the panel', async () => {
    renderPanel({ isDesktop: false })
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(panel().open).toBe(false)
  })
})

describe('FolderFilesPanel read-only', () => {
  it.each([true, false])('has no upload, file input, drop zone or delete (desktop: %s), but still previews', async (isDesktop) => {
    const { container } = renderPanel({ readOnly: true, isDesktop })
    await screen.findByText('brief.md')
    expect(screen.queryByRole('button', { name: /upload/i })).toBeNull()
    expect(container.querySelector('input[type="file"]')).toBeNull()
    expect(screen.queryByText(/drop files here/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^brief\.md/ }))
    expect(await screen.findByRole('heading', { name: 'Brief' })).toBeInTheDocument()
  })
})
