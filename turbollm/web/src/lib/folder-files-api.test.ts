// Folder files (GitHub #341): the typed calls behind the Files panel, and the hooks that stay inert without a folder.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderFilesUploadResult } from '@contract/folder-files'
import { ApiError } from './api'
import { chatKeys, useFolderDeletePreview, useFolderFiles } from './chat-queries'
import {
  deleteFolderFile, fetchFolderDeletePreview, fetchFolderFileContent, listFolderFiles, uploadFolderFiles,
} from './folder-files-api'

interface Sent {
  url: string
  init: RequestInit | undefined
}

let sent: Sent[]
let reply: () => Response

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const missingContents = 'The contents of "spec.md" are missing from the data folder. Delete it and upload it again.'

beforeEach(() => {
  sent = []
  reply = () => json(200, {})
  localStorage.setItem('tllm.authToken', 'tok-1')
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), init })
    return reply()
  }))
})

afterEach(() => {
  localStorage.removeItem('tllm.authToken')
  vi.unstubAllGlobals()
})

const headerOf = (s: Sent, name: string) => new Headers(s.init?.headers).get(name)

describe('folder files API', () => {
  it('lists a folder with its id encoded and the auth header sent', async () => {
    const list = { files: [], totalBytes: 0, limits: { maxFiles: 50, maxFolderBytes: 1, maxBytesByKind: { text: 1, image: 1, pdf: 1 }, acceptedExts: ['md'] } }
    reply = () => json(200, list)
    expect(await listFolderFiles('a/b c')).toEqual(list)
    expect(sent[0].url).toBe('/api/v1/folders/a%2Fb%20c/files')
    expect(headerOf(sent[0], 'X-TurboLLM-Auth')).toBe('tok-1')
  })

  it('uploads each picked file in its own request, so a large pick is not refused whole, and merges the results', async () => {
    const stored = (name: string) => ({ id: name, folderId: 'f1', name, kind: 'text', ext: 'md', mime: 'text/markdown', sizeBytes: 1, createdAt: 'x' })
    let n = 0
    reply = () => (++n === 1
      ? json(201, { stored: [stored('a.md')], refused: [] })
      : json(400, { stored: [], refused: [{ name: 'b.svg', reason: 'type_not_allowed', message: 'no' }] }))
    const files = [new File(['# a'], 'a.md'), new File(['b'], 'b.svg')]
    expect(await uploadFolderFiles('f1', files)).toEqual({
      stored: [stored('a.md')], refused: [{ name: 'b.svg', reason: 'type_not_allowed', message: 'no' }],
    })
    expect(sent.map((s) => (s.init?.body as FormData).getAll('file').map((f) => (f as File).name))).toEqual([['a.md'], ['b.svg']])
    for (const s of sent) {
      expect(s.url).toBe('/api/v1/folders/f1/files')
      expect(s.init?.method).toBe('POST')
      expect(headerOf(s, 'Content-Type')).toBeNull()
      expect(headerOf(s, 'X-TurboLLM-Auth')).toBe('tok-1')
    }
  })

  it('keeps what was stored when a later file\'s request fails outright, and reports that file', async () => {
    let n = 0
    reply = () => (++n === 1
      ? json(201, { stored: [{ id: 'a', folderId: 'f1', name: 'a.md', kind: 'text', ext: 'md', mime: 'text/markdown', sizeBytes: 1, createdAt: 'x' }], refused: [] })
      : json(413, { error: { code: 'payload_too_large', message: 'Too large.' } }))
    const result = await uploadFolderFiles('f1', [new File(['a'], 'a.md'), new File(['b'], 'b.md')])
    expect(result.stored.map((f) => f.name)).toEqual(['a.md'])
    expect(result.refused).toMatchObject([{ name: 'b.md', reason: 'write_failed' }])
    expect(result.refused[0].message).toContain('Too large.')
  })

  it('returns the upload result of a 400 where every file was refused, rather than throwing', async () => {
    const result: FolderFilesUploadResult = {
      stored: [], refused: [{ name: 'logo.svg', reason: 'type_not_allowed', message: 'SVG files are not allowed.' }],
    }
    reply = () => json(400, result)
    expect(await uploadFolderFiles('f1', [new File(['<svg/>'], 'logo.svg')])).toEqual(result)
  })

  it('throws an ApiError carrying the code of any other failure', async () => {
    reply = () => json(503, { error: { code: 'storage_unavailable', message: 'No data folder.' } })
    const failure = await uploadFolderFiles('f1', [new File(['a'], 'a.md')]).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure).toMatchObject({ code: 'storage_unavailable', status: 503, message: 'No data folder.' })
  })

  it('throws an ApiError for a 400 that is not an upload result', async () => {
    reply = () => json(400, { error: { code: 'invalid_input', message: 'No file field.' } })
    await expect(uploadFolderFiles('f1', [])).rejects.toMatchObject({ code: 'invalid_input', status: 400 })
  })

  it('deletes one file by its encoded ids', async () => {
    reply = () => json(200, { ok: true })
    await deleteFolderFile('f1', 'x/y')
    expect(sent[0].url).toBe('/api/v1/folders/f1/files/x%2Fy')
    expect(sent[0].init?.method).toBe('DELETE')
  })

  it('fetches content as a blob with auth, adding ?download=1 only when asked', async () => {
    reply = () => new Response('hello', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
    const blob = await fetchFolderFileContent('f1', 'id1')
    expect(blob.size).toBe(5)
    expect(sent[0].url).toBe('/api/v1/folders/f1/files/id1/content')
    expect(headerOf(sent[0], 'X-TurboLLM-Auth')).toBe('tok-1')
    await fetchFolderFileContent('f1', 'id1', { download: true })
    expect(sent[1].url).toBe('/api/v1/folders/f1/files/id1/content?download=1')
  })

  it('throws the server message verbatim when content is missing', async () => {
    reply = () => json(404, { error: { code: 'not_found', message: missingContents } })
    const failure = await fetchFolderFileContent('f1', 'id1').catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(ApiError)
    expect(failure).toMatchObject({ code: 'not_found', status: 404, message: missingContents })
  })

  it('reads the server-counted delete preview of a folder', async () => {
    reply = () => json(200, { chats: 120, files: 2 })
    expect(await fetchFolderDeletePreview('f 1')).toEqual({ chats: 120, files: 2 })
    expect(sent[0].url).toBe('/api/v1/folders/f%201/delete-preview')
  })
})

describe('folder files queries', () => {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: new QueryClient() }, children)

  it('keys a folder and its delete preview under the folder-files prefix the events stream names', () => {
    expect(chatKeys.folderFiles('f1')).toEqual(['folder-files', 'f1'])
    expect(chatKeys.folderDeletePreview('f1')).toEqual(['folder-files', 'f1', 'delete-preview'])
  })

  it('makes no request without a folder', async () => {
    renderHook(() => { useFolderDeletePreview(null); useFolderFiles(null) }, { wrapper })
    await new Promise((r) => setTimeout(r, 20))
    expect(sent).toEqual([])
  })

  it('fetches the delete preview when a folder is named', async () => {
    reply = () => json(200, { chats: 3, files: 0 })
    const { result } = renderHook(() => useFolderDeletePreview('f1'), { wrapper })
    await vi.waitFor(() => expect(result.current.data).toEqual({ chats: 3, files: 0 }))
  })
})
