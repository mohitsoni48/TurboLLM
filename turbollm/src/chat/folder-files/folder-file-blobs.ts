// The bytes of chat folder files (GitHub #341), one file each at <dataDir>/folder-files/<uuid>.<ext> (ADR-215: inside
// the one data folder). A path is built only from a UUID and an allow-listed extension, never from a caller's name.
// Same temp-then-rename write and grace-period sweep as AttachmentStore (ADR-458), but its own folder.
import { randomUUID } from 'node:crypto'
import { mkdirSync, statSync, unlinkSync } from 'node:fs'
import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FOLDER_FILE_EXTS } from './file-type-policy'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TEMP_SUFFIX = '.tmp'

export class FolderFileBlobs {
  /** Null for an in-memory database: there is no data folder to keep bytes in. */
  private readonly folder: string | null

  // db.ts's IN_MEMORY_DATA_DIR, spelled out as AttachmentStore does.
  constructor(dataDir: string) {
    this.folder = dataDir === ':memory:' ? null : join(dataDir, 'folder-files')
  }

  get enabled(): boolean {
    return this.folder !== null
  }

  /** Temp file, then rename: a crash never leaves a half-written file under its final name. */
  async write(id: string, ext: string, bytes: Uint8Array): Promise<void> {
    const path = this.pathOf(id, ext)
    if (path === null) throw new Error('Folder file storage is unavailable or the file id is invalid.')
    mkdirSync(this.folder as string, { recursive: true })
    const temp = `${path}.${randomUUID()}${TEMP_SUFFIX}`
    try {
      await writeFile(temp, bytes)
      await rename(temp, path)
    } catch (e) {
      await rm(temp, { force: true })
      throw e
    }
  }

  /** The stored bytes, or null when the file (or a valid path for it) does not exist. */
  async read(id: string, ext: string): Promise<Buffer | null> {
    const path = this.pathOf(id, ext)
    if (path === null) return null
    try {
      return await readFile(path)
    } catch {
      return null
    }
  }

  /** Deletes the file if it is there; never throws. */
  async remove(id: string, ext: string): Promise<void> {
    const path = this.pathOf(id, ext)
    if (path !== null) await rm(path, { force: true }).catch(() => {})
  }

  /** Deletes every stored file whose `<id>.<ext>` is not in `known`, and every temp file a crashed write left, when
   *  older than `graceMs` (a fresh upload writes its file before its row). Returns how many were deleted. */
  async sweepOrphans(known: ReadonlySet<string>, graceMs: number): Promise<number> {
    if (this.folder === null) return 0
    let names: string[]
    try {
      names = await readdir(this.folder)
    } catch {
      return 0
    }
    const cutoff = Date.now() - graceMs
    let deleted = 0
    for (const name of names) {
      const orphan = name.endsWith(TEMP_SUFFIX) || (isStoredName(name) && !known.has(name))
      if (orphan && removeIfOlder(join(this.folder, name), cutoff)) deleted++
    }
    return deleted
  }

  private pathOf(id: string, ext: string): string | null {
    if (this.folder === null || !UUID_PATTERN.test(id) || !FOLDER_FILE_EXTS.has(ext)) return null
    return join(this.folder, `${id}.${ext}`)
  }
}

function isStoredName(name: string): boolean {
  const dot = name.indexOf('.')
  return dot > 0 && UUID_PATTERN.test(name.slice(0, dot)) && FOLDER_FILE_EXTS.has(name.slice(dot + 1))
}

function removeIfOlder(path: string, cutoff: number): boolean {
  try {
    if (statSync(path).mtimeMs > cutoff) return false
    unlinkSync(path)
    return true
  } catch {
    return false
  }
}
