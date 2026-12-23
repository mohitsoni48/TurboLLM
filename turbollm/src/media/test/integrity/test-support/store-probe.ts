// The storage probe of media-store-integrity checks.md (Harness): every read of the media storage folder and of the
// media record table that these checks make goes through this module. It reads the store through test-support's shared
// read-only storage probe (`media/test/test-support/storage-probe.ts`, TSUP-C-030), so it never touches the daemon's
// handle and never writes; a crash image is read through a copy, because even a read-only connection may change a
// database left mid-write.
//
// It also holds the hold probe of checks.md: the item IDs the media store holds in memory waiting for a chat reference
// (an import's deferred registration, MSTI-C-108), read from the store and never changed.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpDir } from '../../../../test-support/tmp'
import { StorageProbe } from '../../test-support/storage-probe'

const TEMP_FOLDER = '.tmp'
/** Folders under the media storage that hold no media file (the workflow records of media-generation/workflows). */
const NOT_MEDIA_FILES = new Set([TEMP_FOLDER, 'workflows', 'swap-record.json'])

/** Names of the files in place in media storage (`<data>/media`, no temporary folder, no workflow records). */
export function storedFileIds(dataDir: string): string[] {
  const dir = join(dataDir, 'media')
  return existsSync(dir) ? readdirSync(dir).filter((name) => !NOT_MEDIA_FILES.has(name)).sort() : []
}

/** Names in the temporary folder of media storage. */
export function tempNames(dataDir: string): string[] {
  const dir = join(dataDir, 'media', TEMP_FOLDER)
  return existsSync(dir) ? readdirSync(dir).sort() : []
}

/** Whether `mediaId` has a file in place. */
export function hasStoredFile(dataDir: string, mediaId: string): boolean {
  return existsSync(join(dataDir, 'media', mediaId))
}

/** SHA-256 of `mediaId`'s file in place, or null when it has none. */
export function storedFileSha256(dataDir: string, mediaId: string): string | null {
  if (!hasStoredFile(dataDir, mediaId)) return null
  return createHash('sha256').update(readFileSync(join(dataDir, 'media', mediaId))).digest('hex')
}

export interface MediaRecordRow {
  id: string
  deletedAt: number | null
  /** False for a record a store has committed but not yet made visible; true for every record on a schema without the
   *  column (the code before this feature has no such state). */
  visible: boolean
  fileGone: boolean
}

/** Every record of the media record table of the daemon (running or stopped) whose data folder is `dataDir`. */
export function mediaRecords(dataDir: string): MediaRecordRow[] {
  const probe = StorageProbe.open(dataDir)
  try {
    const visible = probe.columns('media_items').includes('visible') ? 'visible' : '1'
    const rows = probe.rows<{ id: string; deleted_at: number | null; visible: number; file_gone: number }>(
      `SELECT id, deleted_at, ${visible} AS visible, file_gone FROM media_items`,
    )
    return rows.map((row) => ({ id: row.id, deletedAt: row.deleted_at, visible: row.visible !== 0, fileGone: row.file_gone !== 0 }))
  } finally {
    probe.close()
  }
}

/** The records of a crash image, read from a copy so the image itself stays as the hard stop left it. */
export function crashImageRecords(image: string): MediaRecordRow[] {
  return mediaRecords(probeCopy(image))
}

/** A copy of a crash image's database files (media files left out), so reading it cannot change the image. */
function probeCopy(image: string): string {
  const copy = join(tmpDir('msti-probe-'), 'data')
  cpSync(image, copy, { recursive: true, filter: (source) => !source.startsWith(join(image, 'media')) })
  return copy
}

/** When the API video `videoId` was marked deleted (null when it was not), read from the API's video table. */
export function apiVideoDeletedAt(dataDir: string, videoId: string): number | null {
  const probe = StorageProbe.open(dataDir)
  try {
    const row = probe.row<{ deleted_at: number | null }>('SELECT deleted_at FROM api_videos WHERE id = ?', videoId)
    if (!row) throw new Error(`the API video table holds no row ${videoId}`)
    return row.deleted_at
  } finally {
    probe.close()
  }
}

/** The API video table of a crash image, read from a copy. */
export function crashImageApiVideoDeletedAt(image: string, videoId: string): number | null {
  return apiVideoDeletedAt(probeCopy(image), videoId)
}

/** IDs of records not marked deleted, visible or not (`records` of the store snapshot). */
export function liveRecordIds(rows: MediaRecordRow[]): string[] {
  return rows.filter((row) => row.deletedAt === null).map((row) => row.id)
}

/** The record of `mediaId`, or undefined when the table holds none. */
export function recordOf(rows: MediaRecordRow[], mediaId: string): MediaRecordRow | undefined {
  return rows.find((row) => row.id === mediaId)
}

/** The hold probe: item IDs the media store holds waiting for a chat reference, as a copy. */
export function deferredHolds(daemon: { deps: unknown }): string[] {
  const store = (daemon.deps as { media?: { store?: { held?: ReadonlySet<string> } } }).media?.store
  if (!store?.held) throw new Error('the media store exposes no deferred holds (deps.media.store.held)')
  return [...store.held]
}
