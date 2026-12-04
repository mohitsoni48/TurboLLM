// The Files panel's preview (GitHub #341): text, Markdown, code and images inline, PDFs as a download only, and a
// missing file's server message shown as it came.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderFile, FolderFileKind } from '@contract/folder-files'
import { ApiError } from '../../../lib/api'
import { fetchFolderFileContent } from '../../../lib/folder-files-api'
import { FilePreview } from './FilePreview'

vi.mock('../../../lib/folder-files-api', () => ({ fetchFolderFileContent: vi.fn() }))

const fetchContent = vi.mocked(fetchFolderFileContent)

function fileOf(name: string, kind: FolderFileKind, sizeBytes = 10): FolderFile {
  const ext = name.slice(name.lastIndexOf('.') + 1)
  return { id: `id-${name}`, folderId: 'f1', name, kind, ext, mime: 'text/plain', sizeBytes, createdAt: '2026-12-01T00:00:00Z' }
}

const serve = (text: string) => fetchContent.mockResolvedValue(new Blob([text]))

beforeEach(() => {
  fetchContent.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('FilePreview', () => {
  it('renders Markdown', async () => {
    serve('# Project spec\n\nBody text.')
    render(<FilePreview folderId="f1" file={fileOf('spec.md', 'text')} />)
    expect(await screen.findByRole('heading', { name: 'Project spec' })).toBeInTheDocument()
  })

  it('renders code in a code block tagged with its language', async () => {
    serve('const answer: number = 42\n')
    const { container } = render(<FilePreview folderId="f1" file={fileOf('main.ts', 'text')} />)
    await waitFor(() => expect(container.querySelector('code[class*="language-ts"]')).not.toBeNull())
    expect(container.querySelector('code')?.textContent).toContain('const answer: number = 42')
  })

  it('keeps code containing a fence intact', async () => {
    const source = 'const md = `\n```js\nx()\n```\n`\n'
    serve(source)
    const { container } = render(<FilePreview folderId="f1" file={fileOf('fence.ts', 'text')} />)
    await waitFor(() => expect(container.querySelector('code')).not.toBeNull())
    expect(container.querySelectorAll('code')).toHaveLength(1)
    expect(container.querySelector('code')?.textContent).toBe(source)
  })

  it('renders plain text in a pre', async () => {
    serve('line one\nline two')
    const { container } = render(<FilePreview folderId="f1" file={fileOf('notes.txt', 'text')} />)
    await waitFor(() => expect(container.querySelector('pre')?.textContent).toBe('line one\nline two'))
  })

  it('shows HTML as literal text, never as elements or a live preview', async () => {
    serve('<h1>Hi</h1><script>alert(1)</script>')
    const { container } = render(<FilePreview folderId="f1" file={fileOf('page.html', 'text')} />)
    await waitFor(() => expect(container.textContent).toContain('<h1>Hi</h1><script>alert(1)</script>'))
    expect(container.querySelector('h1')).toBeNull()
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('iframe')).toBeNull()
  })

  it('shows an image from a blob URL and revokes it on unmount', async () => {
    fetchContent.mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview-1')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const { unmount } = render(<FilePreview folderId="f1" file={fileOf('site.png', 'image')} />)
    expect(await screen.findByRole('img')).toHaveAttribute('src', 'blob:preview-1')
    unmount()
    expect(revoke).toHaveBeenCalledWith('blob:preview-1')
  })

  it('offers a PDF only as a download, fetched with download=1', async () => {
    fetchContent.mockResolvedValue(new Blob(['%PDF-']))
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pdf')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { container } = render(<FilePreview folderId="f1" file={fileOf('paper.pdf', 'pdf')} />)
    expect(fetchContent).not.toHaveBeenCalled()
    expect(container.querySelector('iframe, embed, object, img')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /download/i }))
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect(fetchContent).toHaveBeenCalledWith('f1', 'id-paper.pdf', { download: true })
  })

  it('previews only the first 1 MB of a larger text file, with a note and a download button', async () => {
    serve('a'.repeat(1.5 * 1024 * 1024))
    const { container } = render(<FilePreview folderId="f1" file={fileOf('big.log', 'text', 1.5 * 1024 * 1024)} />)
    expect(await screen.findByText(/truncated/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /download/i })).toBeInTheDocument()
    expect(container.querySelector('pre')?.textContent).toHaveLength(1024 * 1024)
  })

  it('shows the server message when the contents are missing, and does not retry', async () => {
    const missing = 'The contents of "spec.md" are missing from the data folder. Delete it and upload it again.'
    fetchContent.mockRejectedValue(new ApiError('not_found', missing, 404))
    render(<FilePreview folderId="f1" file={fileOf('spec.md', 'text')} />)
    expect(await screen.findByText(missing)).toBeInTheDocument()
    expect(fetchContent).toHaveBeenCalledTimes(1)
  })
})
