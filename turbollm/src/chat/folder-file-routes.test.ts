// /api/v1/folders/:id/files (GitHub #341), in-process: a Hono app with only these routes, a real in-memory
// ConversationStore and a real FolderFileService over a temp blob folder. No listener, no port.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'
import type { FolderFile, FolderFilesList, FolderFilesUploadResult } from '../contract/folder-files'
import type { Deps } from '../deps'
import { tmpDir } from '../test-support/tmp'
import { ConversationStore, IN_MEMORY_DATA_DIR } from './db'
import { registerFolderFileRoutes } from './folder-file-routes'
import { FolderFileBlobs } from './folder-files/folder-file-blobs'
import { FolderFileService, FolderFilesUnavailableError } from './folder-files/folder-file-service'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const MB = 1024 * 1024

interface Harness {
  app: Hono
  db: ConversationStore
  folderId: string
  blobDir: string
}

function harness(o: { inMemoryBlobs?: boolean; secondWriteFails?: boolean } = {}): Harness {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const dataDir = tmpDir('folder-file-routes')
  const real = new FolderFileBlobs(o.inMemoryBlobs ? IN_MEMORY_DATA_DIR : dataDir)
  const blobs = o.secondWriteFails ? fullDiskOnSecondWrite(real) : real
  const app = new Hono()
  registerFolderFileRoutes(app, { db, folderFiles: new FolderFileService({ db, blobs }) } as unknown as Deps)
  return { app, db, folderId: db.createFolder('Q3 plan').id, blobDir: join(dataDir, 'folder-files') }
}

function fullDiskOnSecondWrite(real: FolderFileBlobs): FolderFileBlobs {
  const blobs = Object.create(real) as FolderFileBlobs
  let writes = 0
  blobs.write = async (id, ext, bytes) => {
    if (++writes === 2) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    return real.write(id, ext, bytes)
  }
  return blobs
}

function form(...files: File[]): FormData {
  const data = new FormData()
  for (const file of files) data.append('file', file)
  return data
}

const md = (name: string, body = '# hi') => new File([body], name)

async function upload(h: Harness, ...files: File[]): Promise<Response> {
  return h.app.request(`/api/v1/folders/${h.folderId}/files`, { method: 'POST', body: form(...files) })
}

async function stored(h: Harness, ...files: File[]): Promise<FolderFile[]> {
  return ((await (await upload(h, ...files)).json()) as FolderFilesUploadResult).stored
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code
}

test('list is 200 with the files, 404 for an unknown folder', async () => {
  const h = harness()
  await upload(h, md('a.md'))
  const res = await h.app.request(`/api/v1/folders/${h.folderId}/files`)
  assert.equal(res.status, 200)
  const list = (await res.json()) as FolderFilesList
  assert.deepEqual(list.files.map((f) => f.name), ['a.md'])
  assert.equal(list.limits.maxFiles, 50)
  assert.ok(list.limits.acceptedExts.includes('md') && !list.limits.acceptedExts.includes('svg'))

  const missing = await h.app.request('/api/v1/folders/nope/files')
  assert.equal(missing.status, 404)
  assert.equal(await errorCode(missing), 'not_found')
})

test('upload is 201 with stored and refused files', async () => {
  const h = harness()
  const res = await upload(h, md('a.md'), new File(['<svg/>'], 'logo.svg'))
  assert.equal(res.status, 201)
  const body = (await res.json()) as FolderFilesUploadResult
  assert.deepEqual(body.stored.map((f) => f.name), ['a.md'])
  assert.deepEqual(body.refused.map((r) => [r.name, r.reason]), [['logo.svg', 'type_not_allowed']])
})

test('a file the data folder could not take is refused as write_failed, not a 500, and the rest are stored', async () => {
  const h = harness({ secondWriteFails: true })
  const res = await upload(h, md('a.md'), md('b.md'))
  assert.equal(res.status, 201)
  const body = (await res.json()) as FolderFilesUploadResult
  assert.deepEqual(body.stored.map((f) => f.name), ['a.md'])
  assert.deepEqual(body.refused.map((r) => [r.name, r.reason]), [['b.md', 'write_failed']])
})

test('upload with every file refused is 400 with the same body', async () => {
  const h = harness()
  const res = await upload(h, new File(['<svg/>'], 'logo.svg'))
  assert.equal(res.status, 400)
  const body = (await res.json()) as FolderFilesUploadResult
  assert.deepEqual(body.stored, [])
  assert.equal(body.refused[0].reason, 'type_not_allowed')
})

test('upload without a file field is 400 invalid_input', async () => {
  const h = harness()
  const data = new FormData()
  data.append('note', 'no files here')
  const res = await h.app.request(`/api/v1/folders/${h.folderId}/files`, { method: 'POST', body: data })
  assert.equal(res.status, 400)
  assert.equal(await errorCode(res), 'invalid_input')
})

test('upload to an unknown folder is 404', async () => {
  const h = harness()
  const res = await h.app.request('/api/v1/folders/nope/files', { method: 'POST', body: form(md('a.md')) })
  assert.equal(res.status, 404)
  assert.equal(await errorCode(res), 'not_found')
})

test('a body over 64 MB is 413 payload_too_large', async () => {
  const h = harness()
  const res = await h.app.request(`/api/v1/folders/${h.folderId}/files`, {
    method: 'POST',
    headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(64 * MB + 1) },
    body: '--x--',
  })
  assert.equal(res.status, 413)
  assert.equal(await errorCode(res), 'payload_too_large')
})

test('upload with an in-memory data folder is 503 storage_unavailable', async () => {
  const h = harness({ inMemoryBlobs: true })
  const res = await upload(h, md('a.md'))
  assert.equal(res.status, 503)
  const { error } = (await res.json()) as { error: { code: string; message: string } }
  assert.deepEqual(error, { code: 'storage_unavailable', message: new FolderFilesUnavailableError().message })
})

test('delete is 200, then 404', async () => {
  const h = harness()
  const [file] = await stored(h, md('a.md'))
  const url = `/api/v1/folders/${h.folderId}/files/${file.id}`
  const first = await h.app.request(url, { method: 'DELETE' })
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), { ok: true })
  const second = await h.app.request(url, { method: 'DELETE' })
  assert.equal(second.status, 404)
  assert.equal(await errorCode(second), 'not_found')
})

async function content(h: Harness, file: FolderFile, query = ''): Promise<Response> {
  return h.app.request(`/api/v1/folders/${h.folderId}/files/${file.id}/content${query}`)
}

function assertSandboxed(res: Response): void {
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('content-security-policy'), 'sandbox')
}

test('content of a .md file is plain text, sandboxed, with no disposition', async () => {
  const h = harness()
  const [file] = await stored(h, md('a.md', '# hello'))
  const res = await content(h, file)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8')
  assertSandboxed(res)
  assert.equal(res.headers.get('content-disposition'), null)
  assert.equal(await res.text(), '# hello')
})

test('content of an .html file is served as plain text', async () => {
  const h = harness()
  const [file] = await stored(h, md('page.html', '<script>alert(1)</script>'))
  const res = await content(h, file)
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8')
  assertSandboxed(res)
})

test('content of a .png file is image/png', async () => {
  const h = harness()
  const [file] = await stored(h, new File([PNG], 'site.png'))
  const res = await content(h, file)
  assert.equal(res.headers.get('content-type'), 'image/png')
  assertSandboxed(res)
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PNG)
})

test('content of a .pdf file is an attachment', async () => {
  const h = harness()
  const [file] = await stored(h, new File(['%PDF-1.7 fake'], 'doc.pdf'))
  const res = await content(h, file)
  assert.equal(res.headers.get('content-type'), 'application/pdf')
  assert.match(res.headers.get('content-disposition') ?? '', /^attachment; filename="doc\.pdf"/)
  assertSandboxed(res)
})

test('content with download=1 is an attachment for any kind, with filename*', async () => {
  const h = harness()
  const [file] = await stored(h, md('notes é.md'))
  const res = await content(h, file, '?download=1')
  assert.match(res.headers.get('content-disposition') ?? '', /^attachment; .*filename\*=UTF-8''notes%20%C3%A9\.md$/)
})

test('content of another folder\'s file id is 404', async () => {
  const h = harness()
  const [file] = await stored(h, md('a.md'))
  const other = h.db.createFolder('Other').id
  const res = await h.app.request(`/api/v1/folders/${other}/files/${file.id}/content`)
  assert.equal(res.status, 404)
  assert.equal(await errorCode(res), 'not_found')
})

test('content of a file whose bytes are gone is 404 with the missing-contents message', async () => {
  const h = harness()
  const [file] = await stored(h, md('spec.md'))
  rmSync(join(h.blobDir, `${file.id}.md`))
  const res = await content(h, file)
  assert.equal(res.status, 404)
  assert.deepEqual(await res.json(), {
    error: { code: 'not_found', message: 'The contents of "spec.md" are missing from the data folder. Delete it and upload it again.' },
  })
})

test('delete-preview counts the folder\'s chats and files', async () => {
  const h = harness()
  for (let i = 0; i < 3; i++) h.db.createConversation({ title: `c${i}`, folderId: h.folderId })
  await upload(h, md('a.md'), md('b.md'))
  const res = await h.app.request(`/api/v1/folders/${h.folderId}/delete-preview`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { chats: 3, files: 2 })
})

test('delete-preview of an unknown folder is 404', async () => {
  const h = harness()
  const res = await h.app.request('/api/v1/folders/nope/delete-preview')
  assert.equal(res.status, 404)
  assert.equal(await errorCode(res), 'not_found')
})

test('two concurrent uploads of one name store spec.md and spec (2).md', async () => {
  const h = harness()
  const results = await Promise.all([stored(h, md('spec.md')), stored(h, md('spec.md'))])
  assert.deepEqual(results.flat().map((f) => f.name).sort(), ['spec (2).md', 'spec.md'])
})
