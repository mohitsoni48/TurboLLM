// /api/v1/folders/:id/files (GitHub #341): the user lists, uploads, previews and deletes the files kept in a chat
// folder. Its own route module (ADR-461); the folder CRUD routes stay in chat-routes.ts. No approval here: this is the
// user, not the model (ADR-151). Served bytes are never rendered as a page: text kinds go out as text/plain, and every
// response carries nosniff and a sandbox CSP. Deps are read inside the handlers only, never at registration.
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { FolderDeletePreview, FolderFilesList, FolderFilesUploadResult } from '../contract/folder-files'
import { contentDisposition, err } from '../api/http'
import type { Deps } from '../deps'
import { sanitizeDisplayName } from './folder-files/file-type-policy'
import { FolderFilesUnavailableError, type FolderFileService, type UploadedFile } from './folder-files/folder-file-service'

const MAX_UPLOAD_REQUEST_BYTES = 64 * 1024 * 1024
const FOLDER_NOT_FOUND = 'Folder not found.'
const FILE_NOT_FOUND = 'File not found.'
const STORAGE_UNAVAILABLE = 'Folder files need a data folder on disk; this daemon runs on an in-memory database.'

export function registerFolderFileRoutes(app: Hono, d: Deps): void {
  app.get('/api/v1/folders/:id/files', (c) => {
    const list = d.folderFiles.list(c.req.param('id'))
    return list ? c.json(list satisfies FolderFilesList) : err(c, 404, 'not_found', FOLDER_NOT_FOUND)
  })

  app.post('/api/v1/folders/:id/files', bodyLimit({
    maxSize: MAX_UPLOAD_REQUEST_BYTES,
    onError: (c) => err(c, 413, 'payload_too_large', 'One upload can be at most 64 MB; send fewer files at a time.'),
  }), (c) => uploadFiles(c, d.folderFiles, c.req.param('id')))

  app.delete('/api/v1/folders/:id/files/:fileId', async (c) => {
    const removed = await d.folderFiles.remove(c.req.param('id'), c.req.param('fileId'))
    return removed ? c.json({ ok: true }) : err(c, 404, 'not_found', FILE_NOT_FOUND)
  })

  app.get('/api/v1/folders/:id/files/:fileId/content', async (c) =>
    serveContent(c, await d.folderFiles.content(c.req.param('id'), c.req.param('fileId'))))

  app.get('/api/v1/folders/:id/delete-preview', (c) => {
    const folderId = c.req.param('id')
    const list = d.folderFiles.list(folderId)
    if (!list) return err(c, 404, 'not_found', FOLDER_NOT_FOUND)
    return c.json({ chats: d.db.countFolderConversations(folderId), files: list.files.length } satisfies FolderDeletePreview)
  })
}

async function uploadFiles(c: Context, folderFiles: FolderFileService, folderId: string): Promise<Response> {
  if (!folderFiles.enabled) return err(c, 503, 'storage_unavailable', STORAGE_UNAVAILABLE)
  const files = await uploadedFiles(c)
  if (files === null) return err(c, 400, 'invalid_input', 'Could not read the uploaded form data.')
  if (files.length === 0) return err(c, 400, 'invalid_input', 'A multipart form with one or more "file" fields is required.')
  let result: FolderFilesUploadResult | null
  try {
    result = await folderFiles.upload(folderId, files)
  } catch (e) {
    if (e instanceof FolderFilesUnavailableError) return err(c, 503, 'storage_unavailable', STORAGE_UNAVAILABLE)
    throw e
  }
  if (!result) return err(c, 404, 'not_found', FOLDER_NOT_FOUND)
  return c.json(result satisfies FolderFilesUploadResult, result.stored.length > 0 ? 201 : 400)
}

/** Every `file` field of the multipart body with its bytes; the part's own Content-Type is ignored. Null when the
 *  body is not a readable form. */
async function uploadedFiles(c: Context): Promise<UploadedFile[] | null> {
  let field: unknown
  try {
    field = (await c.req.parseBody({ all: true })).file
  } catch {
    return null
  }
  const parts = (Array.isArray(field) ? field : [field]).filter((part): part is File => part instanceof File)
  return Promise.all(parts.map(async (part) => ({ name: part.name, bytes: new Uint8Array(await part.arrayBuffer()) })))
}

type FolderFileContent = Awaited<ReturnType<FolderFileService['content']>>

function serveContent(c: Context, found: FolderFileContent): Response {
  if (!found) return err(c, 404, 'not_found', FILE_NOT_FOUND)
  const { file, bytes } = found
  if (bytes === null) {
    return err(c, 404, 'not_found', `The contents of "${file.name}" are missing from the data folder. Delete it and upload it again.`)
  }
  const headers: Record<string, string> = {
    'Content-Type': file.mime,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox',
  }
  if (file.kind === 'pdf' || c.req.query('download') === '1') {
    headers['Content-Disposition'] = contentDisposition(sanitizeDisplayName(file.name, file.ext))
  }
  return c.body(new Uint8Array(bytes), 200, headers)
}
