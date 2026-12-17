import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { FolderFileKind } from '../../contract/folder-files'
import { tmpDir } from '../../test-support/tmp'
import type { PdfParseOutcome } from '../../tools/pdf-text'
import { ConversationStore, IN_MEMORY_DATA_DIR } from '../db'
import { FOLDER_FILE_LIMITS } from './file-type-policy'
import { FolderFileBlobs } from './folder-file-blobs'
import { FOLDER_FILE_MIN_SWEEP_GRACE_MS, FolderFileService, FolderFilesUnavailableError } from './folder-file-service'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const MISSING_CONTENTS = (name: string) =>
  `"${name}" is listed in this folder, but its contents are missing from the data folder. Tell the user to delete it from the folder's Files panel and upload it again.`

type ExtractPdf = (bytes: Uint8Array) => Promise<PdfParseOutcome>

interface Setup {
  db: ConversationStore
  blobs: FolderFileBlobs
  blobDir: string
  service: FolderFileService
  folderId: string
}

function setup(o: { extractPdf?: ExtractPdf; blobs?: FolderFileBlobs } = {}): Setup {
  const db = new ConversationStore(IN_MEMORY_DATA_DIR)
  const dataDir = tmpDir('folder-file-service')
  const blobs = o.blobs ?? new FolderFileBlobs(dataDir)
  const service = new FolderFileService({ db, blobs, extractPdf: o.extractPdf as never })
  return { db, blobs, blobDir: join(dataDir, 'folder-files'), service, folderId: db.createFolder('Q3 plan').id }
}

function text(name: string, body: string): { name: string; bytes: Uint8Array } {
  return { name, bytes: new TextEncoder().encode(body) }
}

function insertRows(db: ConversationStore, folderId: string, count: number, sizeBytes = 1, kind: FolderFileKind = 'text') {
  for (let i = 0; i < count; i++) {
    db.addFolderFile({ id: randomUUID(), folderId, name: `pre-${i}.md`, ext: 'md', kind, sizeBytes, sha256: 'x' })
  }
}

function numberedLines(count: number): string {
  return Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n')
}

/** The text a read handed back, without its header. */
function readBody(result: string): string {
  return result.slice(result.indexOf('\n\n') + 2)
}

test('list and upload of an unknown folder are null', async () => {
  const { service } = setup()
  assert.equal(service.list('nope'), null)
  assert.equal(await service.upload('nope', [text('a.md', 'x')]), null)
})

test('list shows files, their total bytes and the limits', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('a.md', 'abc'), text('b.txt', 'hello')])
  const list = service.list(folderId)
  assert.deepEqual(list?.files.map((f) => f.name), ['a.md', 'b.txt'])
  assert.equal(list?.totalBytes, 8)
  assert.deepEqual(list?.limits, FOLDER_FILE_LIMITS)
})

test('upload stores good files and refuses an svg without stopping the others', async () => {
  const { service, folderId } = setup()
  const result = await service.upload(folderId, [text('a.md', '# a'), text('logo.svg', '<svg/>'), text('b.csv', '1,2')])
  assert.deepEqual(result?.stored.map((f) => f.name), ['a.md', 'b.csv'])
  assert.equal(result?.refused.length, 1)
  assert.equal(result?.refused[0].name, 'logo.svg')
  assert.equal(result?.refused[0].reason, 'type_not_allowed')
  assert.ok(result?.refused[0].message.length)
})

test('the 51st file is refused as folder_full', async () => {
  const { db, service, folderId } = setup()
  insertRows(db, folderId, 50)
  const result = await service.upload(folderId, [text('late.md', 'x')])
  assert.deepEqual(result?.refused.map((r) => r.reason), ['folder_full'])
})

test('a file that would take the folder over 200 MB is refused as folder_too_large', async () => {
  const { db, service, folderId } = setup()
  insertRows(db, folderId, 2, FOLDER_FILE_LIMITS.maxFolderBytes / 2 - 2)
  const result = await service.upload(folderId, [text('small.md', 'ok'), text('big.md', 'too much')])
  assert.deepEqual(result?.stored.map((f) => f.name), ['small.md'])
  assert.deepEqual(result?.refused.map((r) => r.reason), ['folder_too_large'])
})

test('a duplicate name is stored as "name (2).ext"', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('report.md', 'a')])
  const result = await service.upload(folderId, [text('REPORT.md', 'b'), text('report.md', 'c')])
  assert.deepEqual(result?.stored.map((f) => f.name), ['REPORT (2).md', 'report (3).md'])
})

test('a failed row insert removes its blob and refuses the file as name_conflict, without throwing', async () => {
  const { db, service, folderId, blobs } = setup()
  db.addFolderFile = () => { throw new Error('UNIQUE constraint failed: folder_files.folder_id, folder_files.name') }
  const result = await service.upload(folderId, [text('spec.md', 'x')])
  assert.deepEqual(result?.stored, [])
  assert.equal(result?.refused[0].reason, 'name_conflict')
  assert.equal(result?.refused[0].message,
    '"spec.md" could not be saved because a file with the same name was added at the same time. Try again.')
  assert.equal(await blobs.sweepOrphans(new Set(), 0), 0, 'no blob was left behind')
})

test('a row insert that fails because the folder was deleted mid-upload is refused as folder_gone, not name_conflict', async () => {
  const { db, service, folderId, blobs } = setup()
  const insert = db.addFolderFile.bind(db)
  db.addFolderFile = (row) => {
    db.deleteFolder(folderId)
    return insert(row)
  }
  const result = await service.upload(folderId, [text('spec.md', 'x')])
  assert.deepEqual(result?.stored, [])
  assert.equal(result?.refused[0].reason, 'folder_gone')
  assert.equal(result?.refused[0].message, '"spec.md" was not added: its folder was deleted while it uploaded.')
  assert.equal(await blobs.sweepOrphans(new Set(), 0), 0, 'no blob was left behind')
})

test('a row insert that fails for another reason is refused as write_failed with the error, not name_conflict', async () => {
  const { db, service, folderId } = setup()
  db.addFolderFile = () => { throw new Error('database is locked') }
  const result = await service.upload(folderId, [text('spec.md', 'x')])
  assert.equal(result?.refused[0].reason, 'write_failed')
  assert.match(result?.refused[0].message ?? '', /database is locked/)
})

/** Real blobs whose second write fails as a full disk does. */
function blobsWithFullDiskOnSecondWrite(): { blobs: FolderFileBlobs; removed: string[] } {
  const real = new FolderFileBlobs(tmpDir('folder-file-service-enospc'))
  const blobs = Object.create(real) as FolderFileBlobs
  const removed: string[] = []
  let writes = 0
  blobs.write = async (id, ext, bytes) => {
    if (++writes === 2) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    return real.write(id, ext, bytes)
  }
  blobs.remove = async (id, ext) => {
    removed.push(id)
    return real.remove(id, ext)
  }
  return { blobs, removed }
}

test('a blob write that fails refuses that file as write_failed, cleans up and still tries the next', async () => {
  const { blobs, removed } = blobsWithFullDiskOnSecondWrite()
  const { service, folderId } = setup({ blobs })
  const result = await service.upload(folderId, [text('a.md', 'a'), text('b.md', 'b'), text('c.md', 'c')])
  assert.deepEqual(result?.stored.map((f) => f.name), ['a.md', 'c.md'])
  assert.deepEqual(result?.refused, [{
    name: 'b.md',
    reason: 'write_failed',
    message: '"b.md" could not be saved: the data folder could not be written (ENOSPC).',
  }])
  assert.equal(removed.length, 1, 'the partial blob is removed')
  assert.deepEqual(service.list(folderId)?.files.map((f) => f.name), ['a.md', 'c.md'])
})

test('remove deletes the row and the blob', async () => {
  const { service, folderId, blobs } = setup()
  const [file] = (await service.upload(folderId, [text('a.md', 'x')]))?.stored ?? []
  assert.equal(await service.remove(folderId, file.id), true)
  assert.deepEqual(service.list(folderId)?.files, [])
  assert.equal(await blobs.read(file.id, 'md'), null)
  assert.equal(await service.remove(folderId, file.id), false)
})

test('removeBlobs deletes the files of rows already gone', async () => {
  const { db, service, folderId, blobs } = setup()
  const stored = (await service.upload(folderId, [text('a.md', 'x'), text('b.md', 'y')]))?.stored ?? []
  const { files } = db.deleteFolder(folderId)
  await service.removeBlobs(files)
  for (const file of stored) assert.equal(await blobs.read(file.id, file.ext), null)
})

test('content returns the file and its bytes, null for another folder\'s id', async () => {
  const { db, service, folderId } = setup()
  const [file] = (await service.upload(folderId, [text('a.md', 'hello')]))?.stored ?? []
  const content = await service.content(folderId, file.id)
  assert.deepEqual(content?.file, file)
  assert.equal(content?.bytes?.toString('utf8'), 'hello')
  assert.equal(await service.content(db.createFolder('Other').id, file.id), null)
})

test('readForModel pages a long text file and names the next offset', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('spec.md', numberedLines(1000))])

  const first = await service.readForModel(folderId, 'spec.md', {}, 200)
  const header = first.split('\n')[0]
  const match = /^spec\.md, lines 1-(\d+) of 1000, [\d.]+ KB\. Call again with offset=(\d+) to continue\.$/.exec(header)
  assert.ok(match, header)
  const [last, next] = [Number(match[1]), Number(match[2])]
  assert.equal(next, last + 1)
  assert.ok(first.includes(`line ${last}\n`) || first.endsWith(`line ${last}`))
  assert.ok(!first.includes(`line ${next}\n`))

  const second = await service.readForModel(folderId, 'spec.md', { offset: next }, 200)
  assert.ok(second.startsWith(`spec.md, lines ${next}-`), second.split('\n')[0])
  assert.ok(second.includes(`line ${next}\n`))
})

test('readForModel with a window reaching the last line has no "Call again" sentence', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('short.md', numberedLines(5))])
  const result = await service.readForModel(folderId, 'short.md', { offset: 2, limit: 10 }, 10_000)
  assert.equal(result.split('\n')[0], 'short.md, lines 2-5 of 5, 34 B.')
  assert.ok(result.endsWith('line 2\nline 3\nline 4\nline 5'))
})

test('readForModel honours limit', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('spec.md', numberedLines(50))])
  const result = await service.readForModel(folderId, 'spec.md', { offset: 10, limit: 3 }, 10_000)
  assert.ok(result.startsWith('spec.md, lines 10-12 of 50,'))
  assert.ok(result.includes('Call again with offset=13 to continue.'))
})

const LONG_LINE_NOTE = ' Lines longer than 2,000 characters are counted as several lines.'

/** Every window of `name` from offset 1 to the end, at `budgetChars`. */
async function readAllWindows(service: FolderFileService, folderId: string, name: string, budgetChars: number) {
  const windows: string[] = []
  let offset: number | undefined = 1
  while (offset !== undefined) {
    const result = await service.readForModel(folderId, name, { offset }, budgetChars)
    windows.push(result)
    const next = /Call again with offset=(\d+)/.exec(result)?.[1]
    offset = next === undefined ? undefined : Number(next)
  }
  return windows
}

test('readForModel counts a minified one-line file as 2,000-character lines and pages through all of it', async () => {
  const { service, folderId } = setup()
  const line = Array.from({ length: 118_891 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('')
  await service.upload(folderId, [text('data.json', line)])

  const windows = await readAllWindows(service, folderId, 'data.json', 20_000)
  assert.equal(windows[0].split('\n')[0],
    `data.json, lines 1-10 of 60, 116.1 KB. Call again with offset=11 to continue.${LONG_LINE_NOTE}`)
  assert.equal(windows.length, 6)
  assert.ok(!windows[5].includes('Call again'), windows[5].split('\n')[0])
  assert.equal(windows.map(readBody).join(''), line)
})

test('readForModel splits a 2,001-character line into two lines', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('wide.txt', `${'x'.repeat(2_001)}\nnext`)])
  const result = await service.readForModel(folderId, 'wide.txt', {}, 20_000)
  assert.equal(result.split('\n')[0], `wide.txt, lines 1-3 of 3, 2 KB.${LONG_LINE_NOTE}`)
  assert.equal(readBody(result), `${'x'.repeat(2_001)}\nnext`)
})

test('readForModel never splits a long line inside a surrogate pair', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('emoji.txt', `${'a'.repeat(1_999)}😀b`)])
  const first = await service.readForModel(folderId, 'emoji.txt', { limit: 1 }, 20_000)
  const second = await service.readForModel(folderId, 'emoji.txt', { offset: 2 }, 20_000)
  assert.equal(readBody(first), 'a'.repeat(1_999))
  assert.equal(readBody(second), '😀b')
})

test('readForModel of a file with no long line adds no note', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('short.md', numberedLines(3))])
  assert.ok(!(await service.readForModel(folderId, 'short.md', {}, 20_000)).includes(LONG_LINE_NOTE))
})

test('readForModel of an unknown name lists the folder\'s names', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('a.md', 'x'), text('b.txt', 'y')])
  const result = await service.readForModel(folderId, 'nope.md', {}, 1000)
  assert.ok(result.includes('nope.md'))
  assert.ok(result.includes('a.md') && result.includes('b.txt'))
})

test('readForModel matches a name ignoring case', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [text('Spec.md', 'hello')])
  const result = await service.readForModel(folderId, 'spec.MD', {}, 1000)
  assert.ok(result.startsWith('Spec.md, lines 1-1 of 1'))
  assert.ok(result.endsWith('hello'))
})

test('readForModel parses a PDF once for two pages of reads', async () => {
  let calls = 0
  const extractPdf: ExtractPdf = async () => {
    calls++
    return { kind: 'text', text: numberedLines(300) }
  }
  const { service, folderId } = setup({ extractPdf })
  await service.upload(folderId, [text('doc.pdf', '%PDF-1.7 fake')])
  const first = await service.readForModel(folderId, 'doc.pdf', {}, 300)
  const next = Number(/offset=(\d+)/.exec(first)?.[1])
  const second = await service.readForModel(folderId, 'doc.pdf', { offset: next }, 300)
  assert.ok(second.includes(`line ${next}\n`))
  assert.equal(calls, 1)
})

test('every PDF failure outcome becomes a sentence, not a throw', async () => {
  const outcomes: PdfParseOutcome[] = [{ kind: 'unreadable' }, { kind: 'timeout' }, { kind: 'busy' }, { kind: 'unavailable' }, { kind: 'scanned_offline' }]
  const sentences = new Set<string>()
  for (const outcome of outcomes) {
    const { service, folderId } = setup({ extractPdf: async () => outcome })
    await service.upload(folderId, [text('doc.pdf', '%PDF-1.7 fake')])
    const result = await service.readForModel(folderId, 'doc.pdf', {}, 1000)
    assert.ok(result.length > 0 && !result.startsWith('doc.pdf, lines'), outcome.kind)
    sentences.add(result)
  }
  assert.equal(sentences.size, 5, 'each outcome has its own sentence')
})

test('a PDF read partly by OCR, or with unread pages, says so around its text, and its data dir reaches the reader', async () => {
  const seen: unknown[] = []
  const { service, folderId } = setup({
    extractPdf: (async (_bytes: Uint8Array, opts?: unknown) => {
      seen.push(opts)
      return { kind: 'text', text: 'Invoice total 120', ocrPages: [2], skippedPages: [3] }
    }) as never,
  })
  await service.upload(folderId, [text('doc.pdf', '%PDF-1.7 fake')])
  const result = await service.readForModel(folderId, 'doc.pdf', {}, 4000)
  assert.match(result, /Pages 2 are scans and were read by text recognition/)
  assert.match(result, /Invoice total 120/)
  assert.match(result, /Pages 3 have no text and could not be read/)
  assert.deepEqual(seen, [{ dataDir: undefined }])
})

test('a PDF reader that throws still yields text', async () => {
  const { service, folderId } = setup({ extractPdf: async () => { throw new Error('boom') } })
  await service.upload(folderId, [text('doc.pdf', '%PDF-1.7 fake')])
  const result = await service.readForModel(folderId, 'doc.pdf', {}, 1000)
  assert.ok(result.includes('doc.pdf'))
})

test('readForModel of an image says it cannot be read as text', async () => {
  const { service, folderId } = setup()
  await service.upload(folderId, [{ name: 'site.png', bytes: PNG }])
  assert.equal(await service.readForModel(folderId, 'site.png', {}, 1000),
    'site.png is an image (image/png, 12 B). Images cannot be read as text; ask the user to attach it to their message.')
})

test('a disabled blob store disables the service and upload throws FolderFilesUnavailableError', async () => {
  const { service, folderId } = setup({ blobs: new FolderFileBlobs(IN_MEMORY_DATA_DIR) })
  assert.equal(service.enabled, false)
  await assert.rejects(service.upload(folderId, [text('a.md', 'x')]), FolderFilesUnavailableError)
})

test('an enabled blob store enables the service', () => {
  assert.equal(setup().service.enabled, true)
})

test('concurrent uploads into a folder with one free slot store exactly one file', async () => {
  const { db, service, folderId } = setup()
  insertRows(db, folderId, 49)
  const results = await Promise.all([service.upload(folderId, [text('a.md', 'a')]), service.upload(folderId, [text('b.md', 'b')])])
  assert.equal(results.reduce((n, r) => n + (r?.stored.length ?? 0), 0), 1)
  assert.deepEqual(results.flatMap((r) => r?.refused.map((x) => x.reason) ?? []), ['folder_full'])
})

test('concurrent uploads of one name get the plain name first and "(2)" second, every time', async () => {
  const { db, service } = setup()
  for (let i = 0; i < 20; i++) {
    const folderId = db.createFolder(`f${i}`).id
    const [first, second] = await Promise.all([service.upload(folderId, [text('spec.md', '1')]), service.upload(folderId, [text('spec.md', '2')])])
    assert.deepEqual(first?.stored.map((f) => f.name), ['spec.md'])
    assert.deepEqual(second?.stored.map((f) => f.name), ['spec (2).md'])
  }
})

test('an upload to one folder does not wait for a slow upload to another', async () => {
  const dataDir = tmpDir('folder-file-service-slow')
  const real = new FolderFileBlobs(dataDir)
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let writes = 0
  const blobs = Object.create(real) as FolderFileBlobs
  blobs.write = async (id, ext, bytes) => {
    if (writes++ === 0) await gate
    return real.write(id, ext, bytes)
  }
  const { db, service, folderId: slowFolder } = setup({ blobs })
  const fastFolder = db.createFolder('B').id

  const order: string[] = []
  const slow = service.upload(slowFolder, [text('a.md', 'a')]).then(() => order.push('A'))
  const fast = service.upload(fastFolder, [text('b.md', 'b')]).then(() => order.push('B'))
  await fast
  release()
  await slow
  assert.deepEqual(order, ['B', 'A'])
})

test('a stored file whose blob is gone lists, reads as missing, and can still be removed', async () => {
  const { service, folderId, blobDir } = setup()
  const [file] = (await service.upload(folderId, [text('spec.md', 'x')]))?.stored ?? []
  rmSync(join(blobDir, `${file.id}.md`))

  assert.deepEqual(await service.content(folderId, file.id), { file, bytes: null })
  assert.equal(await service.readForModel(folderId, 'spec.md', {}, 1000), MISSING_CONTENTS('spec.md'))
  assert.deepEqual(service.list(folderId)?.files, [file])
  assert.equal(await service.remove(folderId, file.id), true)
})

test('sweepOrphans passes the known names and never less than the one-hour floor', async () => {
  const graces: number[] = []
  const known: Array<ReadonlySet<string>> = []
  const blobs = {
    enabled: true,
    sweepOrphans: async (names: ReadonlySet<string>, graceMs: number) => {
      known.push(names)
      graces.push(graceMs)
      return 3
    },
  } as unknown as FolderFileBlobs
  const { db, service, folderId } = setup({ blobs })
  insertRows(db, folderId, 1)

  assert.equal(await service.sweepOrphans(1), 3)
  await service.sweepOrphans(7_200_000)

  assert.equal(FOLDER_FILE_MIN_SWEEP_GRACE_MS, 3_600_000)
  assert.deepEqual(graces, [3_600_000, 7_200_000])
  assert.deepEqual(known[0], db.allFolderFileNames())
})
