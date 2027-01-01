// Where media files live (MGEN-C-050, MGEN-C-108, MSTI-C-106): `<data>/media/<mediaId>` for a file in place and
// `<data>/media/.tmp/<uuid>` while it is written. A name a backend or an upload gave the file is never used. The swap
// record and the workflow records also live in `<data>/media` and are never media files.
import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const TEMP_FOLDER = '.tmp'
const MEDIA_ID = /^[0-9a-f-]{36}$/

export class MediaLayout {
  readonly dir: string
  readonly tempDir: string

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'media')
    this.tempDir = join(this.dir, TEMP_FOLDER)
  }

  /** The path of `mediaId`'s file in place; throws for anything that is not a media ID. */
  pathOf(mediaId: string): string {
    if (!MEDIA_ID.test(mediaId)) throw new Error(`not a media ID: ${mediaId}`)
    return join(this.dir, mediaId)
  }

  /** A new path in the temporary folder, for a file being written. */
  newTempPath(): string {
    return join(this.tempDir, randomUUID())
  }

  /** IDs of every file in place (for the orphan sweep). */
  storedIds(): string[] {
    try {
      return readdirSync(this.dir).filter((name) => MEDIA_ID.test(name))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}
