// Files kept in a chat folder (GitHub #341, src/chat/folder-file-routes.ts): list, upload, delete, preview content,
// and the server-counted delete preview the folder delete dialog shows.
//
// `request()` in api.ts is module-private, so this follows voice-api.ts and keeps its own copy against the shared
// ApiError/authHeaders.
import type { FolderDeletePreview, FolderFilesList, FolderFilesUploadResult } from '@contract/folder-files'
import { ApiError, authHeaders } from './api'

export function listFolderFiles(folderId: string): Promise<FolderFilesList> {
  return request<FolderFilesList>(folderFilesPath(folderId))
}

/** One request per file, the results merged: the server caps a request at 64 MB, so a pick of several large images
 *  sent together was refused whole with a 413 and nothing was stored. Every refusal reaches the caller: a 400 whose
 *  body is an upload result (nothing stored) is returned, not thrown. A request that fails outright throws, unless
 *  an earlier file was already stored: then the result carries what was stored and the failure as a refusal. */
export async function uploadFolderFiles(folderId: string, files: File[]): Promise<FolderFilesUploadResult> {
  if (files.length <= 1) return uploadBatch(folderId, files)
  const merged: FolderFilesUploadResult = { stored: [], refused: [] }
  for (const file of files) {
    try {
      const result = await uploadBatch(folderId, [file])
      merged.stored.push(...result.stored)
      merged.refused.push(...result.refused)
    } catch (e) {
      if (merged.stored.length === 0) throw e
      merged.refused.push({ name: file.name, reason: 'write_failed', message: `"${file.name}" could not be uploaded: ${e instanceof Error ? e.message : String(e)}` })
    }
  }
  return merged
}

async function uploadBatch(folderId: string, files: File[]): Promise<FolderFilesUploadResult> {
  const form = new FormData()
  for (const file of files) form.append('file', file, file.name)
  const reply = await send(folderFilesPath(folderId), { method: 'POST', body: form })
  if (reply.ok || isUploadResult(reply.data)) return reply.data as FolderFilesUploadResult
  throw apiErrorOf(reply)
}

export function deleteFolderFile(folderId: string, fileId: string): Promise<{ ok: true }> {
  return request<{ ok: true }>(folderFilePath(folderId, fileId), { method: 'DELETE' })
}

/** The file's bytes, fetched with the auth header (never a token in a URL). */
export async function fetchFolderFileContent(
  folderId: string, fileId: string, opts: { download?: boolean } = {},
): Promise<Blob> {
  const query = opts.download ? '?download=1' : ''
  const res = await fetch(`${folderFilePath(folderId, fileId)}/content${query}`, { headers: authHeaders() })
  if (!res.ok) throw apiErrorOf({ status: res.status, data: parseJson(await res.text()) })
  return res.blob()
}

export function fetchFolderDeletePreview(folderId: string): Promise<FolderDeletePreview> {
  return request<FolderDeletePreview>(`${folderPath(folderId)}/delete-preview`)
}

const folderPath = (folderId: string) => `/api/v1/folders/${encodeURIComponent(folderId)}`
const folderFilesPath = (folderId: string) => `${folderPath(folderId)}/files`
const folderFilePath = (folderId: string, fileId: string) => `${folderFilesPath(folderId)}/${encodeURIComponent(fileId)}`

interface Reply {
  ok?: boolean
  status: number
  data: unknown
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const reply = await send(path, init)
  if (!reply.ok) throw apiErrorOf(reply)
  return reply.data as T
}

/** No Content-Type: for a FormData body the browser writes it, boundary included. */
async function send(path: string, init?: RequestInit): Promise<Reply> {
  const res = await fetch(path, { ...init, headers: { Accept: 'application/json', ...authHeaders() } })
  const text = await res.text()
  return { ok: res.ok, status: res.status, data: text ? parseJson(text) : undefined }
}

function apiErrorOf(reply: Reply): ApiError {
  const env = reply.data as { error?: { code?: string; message?: string } } | undefined
  return new ApiError(
    env?.error?.code ?? 'http_error',
    env?.error?.message ?? `Request failed with status ${reply.status}.`,
    reply.status,
  )
}

function isUploadResult(data: unknown): data is FolderFilesUploadResult {
  const body = data as Partial<FolderFilesUploadResult> | undefined
  return Array.isArray(body?.stored) && Array.isArray(body?.refused)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
