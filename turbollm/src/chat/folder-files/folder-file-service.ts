// The rules for files kept in a chat folder (GitHub #341), in one place: what an upload may store and under what name,
// what the user can list, preview and delete, and what the model reads through read_folder_file. Rows live in
// ConversationStore, bytes in FolderFileBlobs. This service never decides tool approval (ADR-151): the caller does.
import { createHash, randomUUID } from 'node:crypto'
import type { FolderFile, FolderFileRefusal, FolderFilesList, FolderFilesUploadResult } from '../../contract/folder-files'
import { extractPdfText, type PdfParseOutcome } from '../../tools/pdf-text'
import type { ConversationStore } from '../db'
import {
  FOLDER_FILE_LIMITS,
  classifyFolderFile,
  formatFileSize,
  sanitizeDisplayName,
  uniqueName,
} from './file-type-policy'
import type { FolderFileBlobs } from './folder-file-blobs'

/** No sweep deletes a blob younger than this: an upload writes its blob before its row. */
export const FOLDER_FILE_MIN_SWEEP_GRACE_MS = 60 * 60_000

const PDF_TEXT_CACHE_ENTRIES = 8

/** Thrown by upload when there is no data folder to keep bytes in (an in-memory database). */
export class FolderFilesUnavailableError extends Error {
  constructor() {
    super('Folder files need a data folder on disk; this daemon runs on an in-memory database.')
    this.name = 'FolderFilesUnavailableError'
  }
}

export interface UploadedFile {
  name: string
  bytes: Uint8Array
}

type ReadWindow = { offset?: number; limit?: number }
type Refusal = FolderFilesUploadResult['refused'][number]

export class FolderFileService {
  private readonly db: ConversationStore
  private readonly blobs: FolderFileBlobs
  private readonly extractPdf: typeof extractPdfText
  /** The daemon's data dir, where a scanned PDF's OCR model is cached (as fetch_url caches it). */
  private readonly dataDir: string | undefined
  /** One upload at a time per folder, so caps and "(2)" names hold across concurrent requests. */
  private readonly uploadLocks = new Map<string, Promise<unknown>>()
  /** Extracted PDF text by file id, most recently used last, so paging through a PDF parses it once. */
  private readonly pdfTextCache = new Map<string, string>()

  constructor(o: { db: ConversationStore; blobs: FolderFileBlobs; extractPdf?: typeof extractPdfText; dataDir?: string }) {
    this.db = o.db
    this.blobs = o.blobs
    this.extractPdf = o.extractPdf ?? extractPdfText
    this.dataDir = o.dataDir
  }

  get enabled(): boolean {
    return this.blobs.enabled
  }

  /** The folder's files, their total size and the limits; null when there is no such folder. */
  list(folderId: string): FolderFilesList | null {
    if (!this.db.getFolder(folderId)) return null
    const files = this.db.listFolderFiles(folderId)
    return { files, totalBytes: files.reduce((sum, f) => sum + f.sizeBytes, 0), limits: FOLDER_FILE_LIMITS }
  }

  /** Stores each file the folder may keep and refuses the rest, each with a reason; null when there is no such
   *  folder. One refused file never stops the others. */
  async upload(folderId: string, files: UploadedFile[]): Promise<FolderFilesUploadResult | null> {
    if (!this.enabled) throw new FolderFilesUnavailableError()
    return this.underFolderLock(folderId, () => this.uploadNow(folderId, files))
  }

  /** Deletes one file's row, then its blob. False when the folder has no such file. */
  async remove(folderId: string, fileId: string): Promise<boolean> {
    const file = this.db.deleteFolderFile(folderId, fileId)
    if (!file) return false
    await this.blobs.remove(file.id, file.ext)
    return true
  }

  /** Deletes the blobs of rows already deleted (a folder delete, after its transaction committed). Best effort. */
  async removeBlobs(files: FolderFile[]): Promise<void> {
    for (const file of files) await this.blobs.remove(file.id, file.ext)
  }

  /** The file and its bytes for a preview; bytes null when the row exists but its blob is gone. */
  async content(folderId: string, fileId: string): Promise<{ file: FolderFile; bytes: Buffer | null } | null> {
    const file = this.db.getFolderFile(folderId, fileId)
    if (!file) return null
    return { file, bytes: await this.blobs.read(file.id, file.ext) }
  }

  /** What read_folder_file hands the model: a window of the named file's text with a header saying how to continue,
   *  or a plain sentence saying why it cannot. Never throws. */
  async readForModel(folderId: string, name: string, window: ReadWindow, budgetChars: number): Promise<string> {
    try {
      const file = this.db.findFolderFileByName(folderId, name)
      if (!file) return this.unknownNameSentence(folderId, name)
      if (file.kind === 'image') return imageSentence(file)
      const text = file.kind === 'pdf' ? await this.pdfText(file) : await this.plainText(file)
      return typeof text === 'string' ? textWindow(file, text, window, budgetChars) : text.sentence
    } catch (e) {
      return `Error: "${name}" could not be read: ${e instanceof Error ? e.message : String(e)}`
    }
  }

  /** Deletes blobs no row names, older than `graceMs` but never younger than FOLDER_FILE_MIN_SWEEP_GRACE_MS. */
  async sweepOrphans(graceMs: number): Promise<number> {
    return this.blobs.sweepOrphans(this.db.allFolderFileNames(), Math.max(graceMs, FOLDER_FILE_MIN_SWEEP_GRACE_MS))
  }

  private async underFolderLock<T>(folderId: string, body: () => Promise<T>): Promise<T> {
    const previous = this.uploadLocks.get(folderId) ?? Promise.resolve()
    const run = previous.catch(() => {}).then(body)
    this.uploadLocks.set(folderId, run)
    try {
      return await run
    } finally {
      if (this.uploadLocks.get(folderId) === run) this.uploadLocks.delete(folderId)
    }
  }

  private async uploadNow(folderId: string, files: UploadedFile[]): Promise<FolderFilesUploadResult | null> {
    if (!this.db.getFolder(folderId)) return null
    const folder = new FolderContents(this.db, folderId)
    const result: FolderFilesUploadResult = { stored: [], refused: [] }
    for (const file of files) {
      const outcome = await this.storeOne(folder, file)
      if ('reason' in outcome) result.refused.push(outcome)
      else result.stored.push(outcome)
    }
    return result
  }

  private async storeOne(folder: FolderContents, upload: UploadedFile): Promise<FolderFile | Refusal> {
    const classified = classifyFolderFile(upload.name, upload.bytes)
    if (!classified.ok) return refusal(upload.name, classified.reason)
    const overCap = folder.refusalFor(upload.bytes.byteLength)
    if (overCap) return refusal(upload.name, overCap)
    const row = {
      id: randomUUID(),
      folderId: folder.id,
      name: folder.freeName(sanitizeDisplayName(upload.name, classified.ext)),
      ext: classified.ext,
      kind: classified.kind,
      sizeBytes: upload.bytes.byteLength,
      sha256: createHash('sha256').update(upload.bytes).digest('hex'),
    }
    try {
      await this.blobs.write(row.id, row.ext, upload.bytes)
    } catch (e) {
      await this.blobs.remove(row.id, row.ext)
      return refusal(row.name, 'write_failed', errorCode(e))
    }
    try {
      const stored = this.db.addFolderFile(row)
      folder.add(stored)
      return stored
    } catch (e) {
      await this.blobs.remove(row.id, row.ext)
      // The folder deleted mid-upload fails the folder_id foreign key; only a UNIQUE(folder_id, name) clash is a
      // same-name upload worth retrying. Anything else is reported as the database error it is.
      if (!this.db.getFolder(folder.id)) return refusal(row.name, 'folder_gone')
      if (/UNIQUE constraint failed/i.test(String((e as Error | null)?.message))) return refusal(row.name, 'name_conflict')
      return refusal(row.name, 'write_failed', errorCode(e) ?? String((e as Error | null)?.message ?? e))
    }
  }

  private unknownNameSentence(folderId: string, name: string): string {
    const names = this.db.listFolderFiles(folderId).map((f) => f.name)
    if (names.length === 0) return `There is no file named "${name}": this chat's folder has no files.`
    return `There is no file named "${name}" in this chat's folder. Its files are: ${names.join(', ')}.`
  }

  private async plainText(file: FolderFile): Promise<string | { sentence: string }> {
    const bytes = await this.blobs.read(file.id, file.ext)
    return bytes === null ? { sentence: missingContentsSentence(file) } : bytes.toString('utf8')
  }

  private async pdfText(file: FolderFile): Promise<string | { sentence: string }> {
    const cached = this.pdfTextCache.get(file.id)
    if (cached !== undefined) {
      this.rememberPdfText(file.id, cached)
      return cached
    }
    const bytes = await this.blobs.read(file.id, file.ext)
    if (bytes === null) return { sentence: missingContentsSentence(file) }
    const outcome = await this.extractPdf(bytes, { dataDir: this.dataDir })
    if (outcome.kind !== 'text') return { sentence: pdfFailureSentence(file, outcome) }
    // The same notes fetch_url gives (tools/builtin.ts): OCR'd pages may misread numbers, and unread pages are named.
    const ocrNote = outcome.ocrPages?.length
      ? `(Pages ${outcome.ocrPages.join(', ')} are scans and were read by text recognition (OCR). Check amounts and names against the original before relying on them.)\n`
      : ''
    const skippedNote = outcome.skippedPages?.length
      ? `\n(Pages ${outcome.skippedPages.join(', ')} have no text and could not be read (scans or blank pages).)`
      : ''
    const text = `${ocrNote}${outcome.text}${skippedNote}`
    this.rememberPdfText(file.id, text)
    return text
  }

  private rememberPdfText(fileId: string, text: string): void {
    this.pdfTextCache.delete(fileId)
    this.pdfTextCache.set(fileId, text)
    const oldest = this.pdfTextCache.keys().next().value
    if (this.pdfTextCache.size > PDF_TEXT_CACHE_ENTRIES && oldest !== undefined) this.pdfTextCache.delete(oldest)
  }
}

/** A folder's file count, bytes and taken names while one upload runs, updated as each file is stored. */
class FolderContents {
  private count: number
  private bytes: number
  private readonly takenNames: Set<string>

  constructor(db: ConversationStore, readonly id: string) {
    const totals = db.folderFileTotals(id)
    this.count = totals.count
    this.bytes = totals.bytes
    this.takenNames = new Set(db.listFolderFiles(id).map((f) => f.name))
  }

  refusalFor(sizeBytes: number): FolderFileRefusal | null {
    if (this.count >= FOLDER_FILE_LIMITS.maxFiles) return 'folder_full'
    if (this.bytes + sizeBytes > FOLDER_FILE_LIMITS.maxFolderBytes) return 'folder_too_large'
    return null
  }

  freeName(wanted: string): string {
    return uniqueName(wanted, this.takenNames)
  }

  add(file: FolderFile): void {
    this.count++
    this.bytes += file.sizeBytes
    this.takenNames.add(file.name)
  }
}

/** `cause` is the error code of a failed write, named in the write_failed message. */
function refusal(name: string, reason: FolderFileRefusal, cause = 'unknown error'): Refusal {
  return { name, reason, message: refusalMessage(name, reason, cause) }
}

function errorCode(e: unknown): string | undefined {
  const code = (e as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

function refusalMessage(name: string, reason: FolderFileRefusal, cause: string): string {
  const quoted = `"${name}"`
  switch (reason) {
    case 'type_not_allowed':
      return `${quoted} is not a type a folder can keep: text and code files, PNG, JPEG, GIF, WebP, BMP and AVIF images, and PDF are.`
    case 'not_utf8_text':
      return `${quoted} is not plain UTF-8 text.`
    case 'content_mismatch':
      return `${quoted} does not contain what its extension says it is.`
    case 'file_too_large':
      return `${quoted} is too large: text and PDF files can be up to ${formatFileSize(FOLDER_FILE_LIMITS.maxBytesByKind.text)}, images up to ${formatFileSize(FOLDER_FILE_LIMITS.maxBytesByKind.image)}.`
    case 'folder_full':
      return `${quoted} was not added: a folder can hold ${FOLDER_FILE_LIMITS.maxFiles} files.`
    case 'folder_too_large':
      return `${quoted} was not added: a folder's files can total ${formatFileSize(FOLDER_FILE_LIMITS.maxFolderBytes)}.`
    case 'name_conflict':
      return `${quoted} could not be saved because a file with the same name was added at the same time. Try again.`
    case 'folder_gone':
      return `${quoted} was not added: its folder was deleted while it uploaded.`
    case 'write_failed':
      return `${quoted} could not be saved: the data folder could not be written (${cause}).`
  }
}

/** `<name>, lines a-b of n, <size>.` plus how to continue, then the lines: at most `limit` of them (default as many
 *  as fit), cut at `budgetChars`. */
function textWindow(file: FolderFile, text: string, window: ReadWindow, budgetChars: number): string {
  const lines = readLines(text)
  if (lines.length === 0) return `${file.name} is empty.`
  const start = window.offset ?? 1
  if (start > lines.length) return `${file.name} has ${lines.length} lines; offset=${start} is past the end.`
  const wanted = lines.slice(start - 1, window.limit === undefined ? undefined : start - 1 + window.limit)
  const body = linesWithinBudget(wanted, budgetChars)
  const end = start + body.length - 1
  const more = end < lines.length ? ` Call again with offset=${end + 1} to continue.` : ''
  const note = lines.some((line) => line.continues) ? LONG_LINE_NOTE : ''
  return `${file.name}, lines ${start}-${end} of ${lines.length}, ${formatFileSize(file.sizeBytes)}.${more}${note}\n\n${joinLines(body)}`
}

/** Lines longer than this are read as several lines of at most this length. resultBudget never goes below it, so
 *  every line fits every read, and a file's line numbers are the same on a local and a remote turn. */
const MAX_LINE_CHARS = 2_000
const LONG_LINE_NOTE = ' Lines longer than 2,000 characters are counted as several lines.'

/** One numbered line of a read: a whole line, or a piece of a longer one that `continues` on the next. */
interface ReadLine {
  text: string
  continues: boolean
}

function readLines(text: string): ReadLine[] {
  return splitLines(text).flatMap(piecesOfLine)
}

function splitLines(text: string): string[] {
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

function piecesOfLine(line: string): ReadLine[] {
  const pieces: ReadLine[] = []
  let from = 0
  while (line.length - from > MAX_LINE_CHARS) {
    const to = cutOutsideSurrogatePair(line, from + MAX_LINE_CHARS)
    pieces.push({ text: line.slice(from, to), continues: true })
    from = to
  }
  pieces.push({ text: line.slice(from), continues: false })
  return pieces
}

/** `cut`, or one earlier when it would part the two halves of a surrogate pair. */
function cutOutsideSurrogatePair(line: string, cut: number): number {
  const code = line.charCodeAt(cut)
  return code >= 0xdc00 && code <= 0xdfff ? cut - 1 : cut
}

/** The leading lines whose joined text fits `budgetChars`; at least one, cut to the budget when it alone is longer. */
function linesWithinBudget(lines: ReadLine[], budgetChars: number): ReadLine[] {
  const kept: ReadLine[] = []
  let used = 0
  for (const line of lines) {
    const cost = line.text.length + (kept.length > 0 && !kept[kept.length - 1].continues ? 1 : 0)
    if (used + cost > budgetChars) break
    kept.push(line)
    used += cost
  }
  if (kept.length > 0 || lines.length === 0) return kept
  return [{ text: lines[0].text.slice(0, Math.max(budgetChars, 1)), continues: false }]
}

/** The lines as text: a piece that continues runs straight into the next, so the original text comes back exactly. */
function joinLines(lines: ReadLine[]): string {
  return lines.map((line, i) => (line.continues || i === lines.length - 1 ? line.text : `${line.text}\n`)).join('')
}

function imageSentence(file: FolderFile): string {
  return `${file.name} is an image (${file.mime}, ${formatFileSize(file.sizeBytes)}). Images cannot be read as text; ask the user to attach it to their message.`
}

function missingContentsSentence(file: FolderFile): string {
  return `"${file.name}" is listed in this folder, but its contents are missing from the data folder. Tell the user to delete it from the folder's Files panel and upload it again.`
}

function pdfFailureSentence(file: FolderFile, outcome: Exclude<PdfParseOutcome, { kind: 'text' }>): string {
  switch (outcome.kind) {
    case 'unreadable':
      return `"${file.name}" could not be read: the PDF has no text layer, or it is damaged or encrypted.`
    case 'timeout':
      return `Reading "${file.name}" took too long and was stopped. Ask the user to paste the part they need.`
    case 'busy':
      return `The PDF reader is busy with other documents, so "${file.name}" was not read. Try again in a moment.`
    case 'unavailable':
      return `The PDF reader is not available in this install, so "${file.name}" cannot be read.`
    case 'scanned_offline':
      return `"${file.name}" is a scanned PDF with no text layer, and the text recognition data could not be downloaded, so it was not read. Ask the user to paste the part they need, or try again once online.`
  }
}
