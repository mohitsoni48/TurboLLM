// read_folder_file (GitHub #341, architecture §3.2/§4): the per-turn tool whose description lists the chat folder's
// files and whose run reads one through the folder-file reader. Driven with a fake reader.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FolderFile, FolderFileKind, FolderFilesList } from '../../contract/folder-files'
import {
  type FolderFileReader,
  READ_FOLDER_FILE,
  READ_FOLDER_FILE_CATALOG_TOOL,
  folderFilesTurnTool,
} from './folder-files-tool'

const PARAMETERS = {
  type: 'object',
  properties: {
    name: { type: 'string', description: "The file's name, exactly as listed." },
    offset: { type: 'integer', minimum: 1, description: 'First line to read (default 1).' },
    limit: { type: 'integer', minimum: 1, description: 'How many lines (default: as many as fit).' },
  },
  required: ['name'],
}

const Q3_PLAN = { id: 'f1', name: 'Q3 plan' }

function folderFile(name: string, kind: FolderFileKind, sizeBytes: number): FolderFile {
  return { id: `id-${name}`, folderId: Q3_PLAN.id, name, kind, ext: name.split('.').pop() ?? '', mime: 'x', sizeBytes, createdAt: '' }
}

interface ReaderCall { folderId: string; name: string; window: { offset?: number; limit?: number }; budgetChars: number }

function fakeReader(files: FolderFile[] | null): FolderFileReader & { calls: ReaderCall[] } {
  const calls: ReaderCall[] = []
  return {
    calls,
    list: (folderId) => files && folderId === Q3_PLAN.id
      ? { files, totalBytes: 0, limits: { maxFiles: 50, maxFolderBytes: 0, maxBytesByKind: { text: 0, image: 0, pdf: 0 }, acceptedExts: [] } } satisfies FolderFilesList
      : null,
    readForModel: async (folderId, name, window, budgetChars) => {
      calls.push({ folderId, name, window, budgetChars })
      return `contents of ${name}`
    },
  }
}

const PLAN_FILES = [
  folderFile('brief.md', 'text', 12 * 1024),
  folderFile('budget.csv', 'text', 3 * 1024),
  folderFile('site.png', 'image', 1.2 * 1024 * 1024),
]

function planTool(files = PLAN_FILES, folder: { id: string; name: string } = Q3_PLAN) {
  const service = fakeReader(files)
  const tool = folderFilesTurnTool({ service, folder, budgetChars: () => 4000 })
  return { service, tool }
}

function run(tool: ReturnType<typeof planTool>['tool'], args: Record<string, unknown>) {
  assert.ok(tool)
  return tool.run(args, new AbortController().signal)
}

test('a chat in no folder gets no tool', () => {
  assert.equal(folderFilesTurnTool({ service: fakeReader(PLAN_FILES), folder: null, budgetChars: () => 4000 }), undefined)
})

test('a folder with no files gets no tool', () => {
  assert.equal(planTool([]).tool, undefined)
})

test('a folder the reader does not know gets no tool', () => {
  const tool = folderFilesTurnTool({ service: fakeReader(null), folder: Q3_PLAN, budgetChars: () => 4000 })
  assert.equal(tool, undefined)
})

test('the description lists the folder and each file with its kind and size, in list order', () => {
  const { tool } = planTool()
  assert.equal(tool?.name, READ_FOLDER_FILE)
  assert.deepEqual(tool?.definition(), {
    type: 'function',
    function: {
      name: 'read_folder_file',
      description: 'Read a file the user added to this chat\'s folder. Files in this chat\'s folder "Q3 plan":\n- brief.md (text, 12 KB)\n- budget.csv (text, 3 KB)\n- site.png (image, 1.2 MB)\nLong files come back in pieces: call again with the offset the result names.',
      parameters: PARAMETERS,
    },
  })
})

test('sizes under a kilobyte are given in bytes', () => {
  const { tool } = planTool([folderFile('a.txt', 'text', 512), folderFile('b.txt', 'text', 1536)])
  assert.match(String(tool?.definition().function.description), /- a\.txt \(text, 512 B\)\n- b\.txt \(text, 1\.5 KB\)/)
})

test('control characters and newlines are stripped from the folder name and file names', () => {
  const { tool } = planTool([folderFile('evil\nname.md', 'text', 10)], { id: Q3_PLAN.id, name: 'Q3\nplan\u0007' })
  const description = String(tool?.definition().function.description)
  assert.match(description, /folder "Q3plan":\n- evilname\.md \(text, 10 B\)\n/)
})

test('line and paragraph separators and format characters are stripped, so a folder name lists on one line', () => {
  const { tool } = planTool([folderFile('a b‮.md', 'text', 10)], { id: Q3_PLAN.id, name: 'Q3 plan​' })
  const description = String(tool?.definition().function.description)
  assert.match(description, /folder "Q3plan":\n- ab\.md \(text, 10 B\)\n/)
})

test('every control, separator and format range is stripped from names while visible text of any script survives', () => {
  const hidden = '\u0000\u001f\u007f\u0085\u009f­  ​‏‪‮⁠⁤﻿\u{e0001}'
  const { tool } = planTool([folderFile(`中😀${hidden}é.md`, 'text', 10)], { id: Q3_PLAN.id, name: `Q3${hidden} plan` })
  const description = String(tool?.definition().function.description)
  assert.match(description, /folder "Q3 plan":\n- 中😀é\.md \(text, 10 B\)\n/)
})

test('run forwards the name, the line window and the budget to the reader', async () => {
  const { tool, service } = planTool()
  const { result } = await run(tool, { name: 'brief.md', offset: 401, limit: 50 })
  assert.equal(result, 'contents of brief.md')
  assert.deepEqual(service.calls, [{ folderId: 'f1', name: 'brief.md', window: { offset: 401, limit: 50 }, budgetChars: 4000 }])
})

test('run without a name answers with an error and reads nothing', async () => {
  const { tool, service } = planTool()
  assert.deepEqual(await run(tool, {}), { result: 'Error: name is required.' })
  assert.deepEqual(await run(tool, { name: '' }), { result: 'Error: name is required.' })
  assert.equal(service.calls.length, 0)
})

test('an offset or limit written as a numeric string is read as that number', async () => {
  const { tool, service } = planTool()
  await run(tool, { name: 'brief.md', offset: '201', limit: ' 50 ' })
  await run(tool, { name: 'brief.md', offset: null })
  assert.deepEqual(service.calls.map((c) => c.window), [{ offset: 201, limit: 50 }, { offset: undefined, limit: undefined }])
})

test('an offset or limit that is not a positive whole number is refused with a sentence naming it, and nothing is read', async () => {
  const { tool, service } = planTool()
  for (const [args, name] of [
    [{ offset: 0 }, 'offset'], [{ offset: 2.5 }, 'offset'], [{ offset: 'abc' }, 'offset'], [{ limit: -1 }, 'limit'], [{ limit: '5x' }, 'limit'],
  ] as const) {
    const { result } = await run(tool, { name: 'brief.md', ...args })
    assert.match(result, new RegExp(`^Error: ${name} must be a positive whole number`), JSON.stringify(args))
  }
  assert.equal(service.calls.length, 0)
})

test('the catalog tool has the same name and parameters and lists no files', () => {
  const fn = READ_FOLDER_FILE_CATALOG_TOOL.function
  assert.equal(fn.name, 'read_folder_file')
  assert.deepEqual(fn.parameters, PARAMETERS)
  assert.ok(fn.description?.startsWith("Read a file the user added to this chat's folder."))
  assert.doesNotMatch(String(fn.description), /Files in this chat's folder|\n- /)
})
