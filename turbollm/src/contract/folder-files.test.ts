// The folder-files contract (GitHub #341, architecture §3.2). contract.test.ts already proves it is types only; this pins
// that it declares exactly the agreed names and fields, so nothing extra (a sha256, a tenant) leaks to the web.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'
import type { FolderDeletePreview, FolderFile, FolderFileLimits, FolderFilesList, FolderFilesUploadResult } from './folder-files'

const FOLDER_FILE_FIELDS = {
  id: 1, folderId: 1, name: 1, kind: 1, ext: 1, mime: 1, sizeBytes: 1, createdAt: 1,
} satisfies Record<keyof FolderFile, 1>
const LIMITS_FIELDS = { maxFiles: 1, maxFolderBytes: 1, maxBytesByKind: 1 } satisfies Record<keyof FolderFileLimits, 1>
const LIST_FIELDS = { files: 1, totalBytes: 1, limits: 1 } satisfies Record<keyof FolderFilesList, 1>
const UPLOAD_FIELDS = { stored: 1, refused: 1 } satisfies Record<keyof FolderFilesUploadResult, 1>
const PREVIEW_FIELDS = { chats: 1, files: 1 } satisfies Record<keyof FolderDeletePreview, 1>

const EXPECTED_EXPORTS = [
  'FolderDeletePreview',
  'FolderFile',
  'FolderFileKind',
  'FolderFileLimits',
  'FolderFileRefusal',
  'FolderFilesList',
  'FolderFilesUploadResult',
]

/** Names of the top-level declarations the contract file exports. */
function exportedNames(): string[] {
  const text = readFileSync(join(import.meta.dirname, 'folder-files.ts'), 'utf8')
  const source = ts.createSourceFile('folder-files.ts', text, ts.ScriptTarget.Latest, true)
  return source.statements
    .filter((s) => ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s))
    .filter((s) => s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
    .map((s) => s.name.text)
    .sort()
}

test('the folder-files contract exports exactly the agreed types', () => {
  assert.deepEqual(exportedNames(), EXPECTED_EXPORTS)
})

test('each folder-files shape declares exactly the agreed fields', () => {
  assert.equal(Object.keys(FOLDER_FILE_FIELDS).length, 8)
  assert.equal(Object.keys(LIMITS_FIELDS).length, 3)
  assert.equal(Object.keys(LIST_FIELDS).length, 3)
  assert.equal(Object.keys(UPLOAD_FIELDS).length, 2)
  assert.equal(Object.keys(PREVIEW_FIELDS).length, 2)
})
