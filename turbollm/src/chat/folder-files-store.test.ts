// Folder-file rows (GitHub #341) in ConversationStore: the metadata half of a folder file; the bytes live in
// FolderFileBlobs. An in-memory store, so nothing touches disk.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { FolderFileKind } from '../contract/folder-files'
import { ConversationStore, IN_MEMORY_DATA_DIR } from './db'

function storeWithFolder(): { store: ConversationStore; folderId: string } {
  const store = new ConversationStore(IN_MEMORY_DATA_DIR)
  return { store, folderId: store.createFolder('Q3 plan').id }
}

function addFile(store: ConversationStore, folderId: string, name: string, sizeBytes = 10, kind: FolderFileKind = 'text') {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  return store.addFolderFile({ id: randomUUID(), folderId, name, ext, kind, sizeBytes, sha256: 'ab'.repeat(32) })
}

test('addFolderFile returns the file with its serve mime and an ISO creation time', () => {
  const { store, folderId } = storeWithFolder()
  const before = Date.now()
  const file = addFile(store, folderId, 'page.html', 42)
  assert.equal(file.folderId, folderId)
  assert.equal(file.name, 'page.html')
  assert.equal(file.ext, 'html')
  assert.equal(file.kind, 'text')
  assert.equal(file.sizeBytes, 42)
  assert.equal(file.mime, 'text/plain; charset=utf-8')
  assert.ok(Date.parse(file.createdAt) >= before - 1000)
  assert.equal(new Date(file.createdAt).toISOString(), file.createdAt)
})

test('listFolderFiles orders by name ignoring case', () => {
  const { store, folderId } = storeWithFolder()
  for (const name of ['beta.md', 'Alpha.md', 'gamma.md']) addFile(store, folderId, name)
  assert.deepEqual(store.listFolderFiles(folderId).map((f) => f.name), ['Alpha.md', 'beta.md', 'gamma.md'])
})

test('getFolderFile with the wrong folder id is null', () => {
  const { store, folderId } = storeWithFolder()
  const other = store.createFolder('Other').id
  const file = addFile(store, folderId, 'a.md')
  assert.deepEqual(store.getFolderFile(folderId, file.id), file)
  assert.equal(store.getFolderFile(other, file.id), null)
})

test('findFolderFileByName prefers an exact match, then a case-insensitive one', () => {
  const { store, folderId } = storeWithFolder()
  const lower = addFile(store, folderId, 'spec.md')
  assert.equal(store.findFolderFileByName(folderId, 'spec.md')?.id, lower.id)
  assert.equal(store.findFolderFileByName(folderId, 'SPEC.MD')?.id, lower.id)
  assert.equal(store.findFolderFileByName(folderId, 'missing.md'), null)
})

test('findFolderFileByName exact match wins over a case-insensitive one', () => {
  const { store, folderId } = storeWithFolder()
  // The unique index normally forbids two case-variants in one folder; drop it so both can exist (a database written
  // before the index, or by hand) and the lookup must still pick the exact one.
  store.handle.exec('DROP INDEX idx_folder_files_name')
  const upper = addFile(store, folderId, 'Spec.md')
  const lower = addFile(store, folderId, 'spec.md')
  assert.equal(store.findFolderFileByName(folderId, 'Spec.md')?.id, upper.id)
  assert.equal(store.findFolderFileByName(folderId, 'spec.md')?.id, lower.id)
})

test('a second Spec.md beside spec.md in one folder is refused by the unique index', () => {
  const { store, folderId } = storeWithFolder()
  addFile(store, folderId, 'spec.md')
  assert.throws(() => addFile(store, folderId, 'Spec.md'))
})

test('the same name in two folders is fine', () => {
  const { store, folderId } = storeWithFolder()
  const other = store.createFolder('Other').id
  addFile(store, folderId, 'spec.md')
  addFile(store, other, 'spec.md')
  assert.equal(store.listFolderFiles(other).length, 1)
})

test('folderFileTotals counts files and bytes of one folder', () => {
  const { store, folderId } = storeWithFolder()
  assert.deepEqual(store.folderFileTotals(folderId), { count: 0, bytes: 0 })
  addFile(store, folderId, 'a.md', 100)
  addFile(store, folderId, 'b.png', 2_000, 'image')
  addFile(store, store.createFolder('Other').id, 'c.md', 7)
  assert.deepEqual(store.folderFileTotals(folderId), { count: 2, bytes: 2_100 })
})

test('deleteFolderFile returns the deleted row, then null', () => {
  const { store, folderId } = storeWithFolder()
  const file = addFile(store, folderId, 'a.md')
  assert.deepEqual(store.deleteFolderFile(folderId, file.id), file)
  assert.equal(store.deleteFolderFile(folderId, file.id), null)
  assert.deepEqual(store.listFolderFiles(folderId), [])
})

test('deleteFolderFile with the wrong folder id deletes nothing', () => {
  const { store, folderId } = storeWithFolder()
  const file = addFile(store, folderId, 'a.md')
  assert.equal(store.deleteFolderFile(store.createFolder('Other').id, file.id), null)
  assert.equal(store.listFolderFiles(folderId).length, 1)
})

test('allFolderFileNames lists every stored file as <id>.<ext>', () => {
  const { store, folderId } = storeWithFolder()
  const a = addFile(store, folderId, 'a.md')
  const b = addFile(store, store.createFolder('Other').id, 'b.png', 5, 'image')
  assert.deepEqual(store.allFolderFileNames(), new Set([`${a.id}.md`, `${b.id}.png`]))
})

test('countFolderConversations is 0 for an empty folder and counts moved chats', () => {
  const { store, folderId } = storeWithFolder()
  assert.equal(store.countFolderConversations(folderId), 0)
  for (let i = 0; i < 3; i++) store.moveConversationToFolder(store.createConversation({ title: `c${i}` }).id, folderId)
  store.createConversation({ title: 'outside' })
  assert.equal(store.countFolderConversations(folderId), 3)
})

test('countFolderConversations counts chats beyond any page size', () => {
  const { store, folderId } = storeWithFolder()
  for (let i = 0; i < 120; i++) store.createConversation({ title: `c${i}`, folderId })
  assert.equal(store.countFolderConversations(folderId), 120)
})
